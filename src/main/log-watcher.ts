import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStatus } from '../shared/types';
import { TaskTracker } from './task-tracker';

const RECENT_WINDOW_MS = 20 * 60 * 1000; // Only inspect sessions touched in last 20 minutes
const TAIL_BYTES = 24 * 1024; // Read only the last 24 KB of any .jsonl file for near-zero disk I/O

function readFileTailLines(filePath: string, maxBytes: number = TAIL_BYTES): string[] {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return [];
    const readSize = Math.min(stat.size, maxBytes);
    const offset = Math.max(0, stat.size - readSize);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, offset);
    const text = buf.toString('utf-8');
    const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
    // Drop potentially truncated leading line if we seeked mid-file
    if (offset > 0 && lines.length > 1) {
      lines.shift();
    }
    return lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function readFileHeadLines(filePath: string, maxBytes: number = 8192): string[] {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return [];
    const readSize = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, 0);
    return buf
      .toString('utf-8')
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('{'));
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export class LogWatcher {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly tracker: TaskTracker,
    private readonly homeDir: string = os.homedir(),
  ) {}

  public start(intervalMs: number = 3500): void {
    this.scanOnce();
    this.timer = setInterval(() => this.scanOnce(), intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public scanOnce(): void {
    const now = Date.now();
    this.scanAntigravityBrains(now);
    this.scanCodexSessions(now);
  }

  private scanAntigravityBrains(now: number): void {
    const appDirs = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
    for (const dirName of appDirs) {
      const brainRoot = path.join(this.homeDir, '.gemini', dirName, 'brain');
      if (!fs.existsSync(brainRoot)) continue;

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(brainRoot, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const transcriptPath = path.join(
          brainRoot,
          entry.name,
          '.system_generated',
          'logs',
          'transcript.jsonl',
        );
        let stat: fs.Stats;
        try {
          stat = fs.statSync(transcriptPath);
        } catch {
          continue;
        }
        if (now - stat.mtimeMs > RECENT_WINDOW_MS) continue;

        const parsed = this.parseAntigravityTranscript(transcriptPath, stat.mtimeMs, now);
        if (parsed) {
          this.tracker.ingestLogSnapshot({
            source: 'antigravity',
            conversationId: entry.name,
            title: parsed.title,
            workspacePath: parsed.workspacePath,
            status: parsed.status,
            statusDetail: parsed.statusDetail,
            transcriptPath,
            updatedAt: Math.round(stat.mtimeMs),
          });
        }
      }
    }
  }

  private parseAntigravityTranscript(
    filePath: string,
    mtimeMs: number,
    now: number,
  ): { title?: string; workspacePath?: string; status: TaskStatus; statusDetail: string } | null {
    const tail = readFileTailLines(filePath);
    if (tail.length === 0) return null;

    let title = '';
    let workspacePath = '';
    const head = readFileHeadLines(filePath);
    for (const line of [...head, ...tail]) {
      try {
        const obj = JSON.parse(line);
        const text =
          obj?.userInput ||
          obj?.user_input ||
          obj?.content ||
          obj?.message?.content ||
          obj?.prompt ||
          '';
        if (!title && typeof text === 'string' && (obj?.role === 'user' || obj?.type === 'user' || text.includes('<USER_REQUEST>'))) {
          title = text;
        }
        if (!workspacePath && typeof obj?.cwd === 'string') {
          workspacePath = obj.cwd;
        }
      } catch {
        // ignore
      }
    }

    const lastRaw = tail[tail.length - 1];
    try {
      const last = JSON.parse(lastRaw);
      const rawStr = lastRaw.toLowerCase();
      if (rawStr.includes('"ask_question"')) {
        return { title, workspacePath, status: 'needs_input', statusDetail: '等待你回答问题' };
      }
      const ageMs = now - mtimeMs;
      if (
        (last?.role === 'assistant' || last?.role === 'model' || last?.type === 'assistant') &&
        !last?.toolCalls &&
        !last?.tool_calls &&
        ageMs > 2500
      ) {
        return { title, workspacePath, status: 'completed', statusDetail: '对话回复已完成' };
      }
      if (ageMs < 45_000) {
        return { title, workspacePath, status: 'running', statusDetail: 'Antigravity 正在处理...' };
      }
    } catch {
      // ignore
    }
    return null;
  }

  private scanCodexSessions(now: number): void {
    const sessionsRoot = path.join(this.homeDir, '.codex', 'sessions');
    if (!fs.existsSync(sessionsRoot)) return;

    const recentFiles: Array<{ filePath: string; mtimeMs: number }> = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      // Sort descending so newest YYYY/MM/DD folders are visited first
      items.sort((a, b) => b.name.localeCompare(a.name));
      for (const it of items.slice(0, 15)) {
        const full = path.join(dir, it.name);
        if (it.isDirectory()) {
          walk(full, depth + 1);
        } else if (it.isFile() && it.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(full);
            if (now - st.mtimeMs <= RECENT_WINDOW_MS) {
              recentFiles.push({ filePath: full, mtimeMs: st.mtimeMs });
            }
          } catch {
            // ignore
          }
        }
      }
    };

    walk(sessionsRoot, 0);

    for (const item of recentFiles.slice(0, 10)) {
      const parsed = this.parseCodexRollout(item.filePath, item.mtimeMs, now);
      if (parsed) {
        const sessionId =
          parsed.sessionId || path.basename(item.filePath, '.jsonl');
        this.tracker.ingestLogSnapshot({
          source: 'codex',
          conversationId: sessionId,
          title: parsed.title,
          workspacePath: parsed.workspacePath,
          status: parsed.status,
          statusDetail: parsed.statusDetail,
          transcriptPath: item.filePath,
          updatedAt: Math.round(item.mtimeMs),
        });
      }
    }
  }

  private parseCodexRollout(
    filePath: string,
    mtimeMs: number,
    now: number,
  ): {
    sessionId?: string;
    title?: string;
    workspacePath?: string;
    status: TaskStatus;
    statusDetail: string;
  } | null {
    const head = readFileHeadLines(filePath);
    const tail = readFileTailLines(filePath);
    if (tail.length === 0 && head.length === 0) return null;

    let sessionId = '';
    let workspacePath = '';
    let title = '';

    for (const line of [...head, ...tail]) {
      try {
        const obj = JSON.parse(line);
        const payload = obj?.payload || obj;
        if (!sessionId && typeof (payload?.id || obj?.session_id || obj?.id) === 'string') {
          if (obj?.type === 'session_meta' || obj?.session_id) {
            sessionId = payload?.id || obj?.session_id;
          }
        }
        if (!workspacePath && typeof payload?.cwd === 'string') {
          workspacePath = payload.cwd;
        }
        if (!title) {
          if (payload?.type === 'user_message' && typeof payload?.message === 'string') {
            title = payload.message;
          } else if (payload?.role === 'user' && Array.isArray(payload?.content)) {
            const txt = payload.content.find((c: any) => typeof c?.text === 'string')?.text;
            if (txt) title = txt;
          } else if (typeof obj?.prompt === 'string') {
            title = obj.prompt;
          }
        }
      } catch {
        // ignore
      }
    }

    // Walk backwards over the tail to determine latest turn state
    for (let i = tail.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(tail[i]);
        const p = obj?.payload || obj;
        const evtType = String(p?.type || obj?.type || '').toLowerCase();

        if (
          evtType.includes('approval_request') ||
          evtType === 'request_user_input' ||
          evtType === 'permission_request'
        ) {
          return {
            sessionId,
            title,
            workspacePath,
            status: 'needs_input',
            statusDetail: '等待你在 Codex 中授权或确认',
          };
        }
        if (evtType === 'task_complete' || evtType === 'turn_complete') {
          return {
            sessionId,
            title,
            workspacePath,
            status: 'completed',
            statusDetail: 'Codex 任务已完成',
          };
        }
        if (evtType === 'turn_aborted' || evtType === 'error') {
          return {
            sessionId,
            title,
            workspacePath,
            status: evtType === 'error' ? 'failed' : 'completed',
            statusDetail: evtType === 'error' ? 'Codex 执行出错' : 'Codex 任务已中止',
          };
        }
        if (
          evtType === 'task_started' ||
          evtType === 'user_message' ||
          evtType === 'function_call' ||
          evtType === 'custom_tool_call' ||
          evtType === 'agent_reasoning'
        ) {
          if (now - mtimeMs < 90_000) {
            return {
              sessionId,
              title,
              workspacePath,
              status: 'running',
              statusDetail: 'Codex 正在执行任务...',
            };
          }
        }
      } catch {
        // ignore
      }
    }

    return null;
  }
}
