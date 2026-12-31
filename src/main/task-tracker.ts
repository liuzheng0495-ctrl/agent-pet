import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { AgentSource, TaskStatus, TrackedTask } from '../shared/types';

export interface HookEnvelopeInput {
  source: string;
  hookEvent: string;
  receivedAt?: number;
  hostPid?: number;
  hostExe?: string;
  hostHwnd?: number;
  hostWindowTitle?: string;
  payload?: Record<string, any>;
}

export interface TaskAlertEvent {
  kind: 'started' | 'needs_input' | 'completed' | 'failed';
  task: TrackedTask;
}

function cleanUserPromptTitle(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const stripped = raw
    .replace(/<USER_REQUEST>/gi, '')
    .replace(/<\/USER_REQUEST>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .trim();
  const firstLine = stripped
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return '';
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
}

function extractWorkspaceName(wsPath?: string): string {
  if (!wsPath) return '';
  const trimmed = wsPath.replace(/[\\/]+$/, '');
  const base = path.win32.basename(trimmed) || path.posix.basename(trimmed);
  return base || trimmed;
}

function describeToolAction(source: AgentSource, toolName: string, args?: Record<string, any>): string {
  if (args) {
    if (typeof args.toolAction === 'string' && args.toolAction.trim()) {
      return args.toolAction.trim();
    }
    if (typeof args.toolSummary === 'string' && args.toolSummary.trim()) {
      return args.toolSummary.trim();
    }
  }
  const lower = (toolName || '').toLowerCase();
  if (lower === 'ask_question') return '向你提问，等待你选择或输入';
  if (lower === 'run_command' || lower === 'bash' || lower === 'exec_command') {
    const cmd = args?.CommandLine || args?.command || args?.cmd || '';
    const shortCmd = typeof cmd === 'string' && cmd.trim() ? `: ${cmd.trim().slice(0, 28)}` : '';
    return `执行终端命令${shortCmd}`;
  }
  if (lower.includes('write') || lower.includes('edit') || lower.includes('replace') || lower === 'apply_patch') {
    const file = args?.Path || args?.TargetFile || args?.file_path || '';
    const base = typeof file === 'string' && file ? ` ${extractWorkspaceName(file)}` : '';
    return `修改文件${base}`;
  }
  if (lower.includes('read') || lower.includes('view')) {
    return '读取项目文件';
  }
  if (lower.includes('search') || lower.includes('browse')) {
    return '检索资料与代码';
  }
  if (lower.includes('subagent') || lower === 'spawn_agent' || lower === 'agent') {
    return '调度子智能体协作';
  }
  return toolName ? `调用工具 ${toolName}` : source === 'codex' ? 'Codex 正在思考与执行' : 'Antigravity 正在执行';
}

export class TaskTracker extends EventEmitter {
  private tasks = new Map<string, TrackedTask>();
  private approvalTimers = new Map<string, NodeJS.Timeout>();
  private pendingPlanFeedback = new Set<string>();

  public getTasks(): TrackedTask[] {
    return Array.from(this.tasks.values()).sort((a, b) => {
      const rank = (s: TaskStatus) =>
        s === 'needs_input' ? 0 : s === 'running' ? 1 : s === 'failed' ? 2 : 3;
      const diff = rank(a.status) - rank(b.status);
      if (diff !== 0) return diff;
      return b.updatedAt - a.updatedAt;
    });
  }

  public handleHookEnvelope(env: HookEnvelopeInput): TrackedTask | null {
    const source: AgentSource =
      String(env.source || '').toLowerCase() === 'codex' ? 'codex' : 'antigravity';
    const payload = env.payload && typeof env.payload === 'object' ? env.payload : {};
    const event = String(env.hookEvent || payload.hookEventName || payload.hook_event_name || '').trim();
    const now = env.receivedAt || Date.now();

    const convId = this.extractConversationId(source, payload);
    const taskId = `${source}:${convId}`;
    const existing = this.tasks.get(taskId);

    const wsPath = this.extractWorkspacePath(payload) || existing?.workspacePath || '';
    const wsName = extractWorkspaceName(wsPath) || existing?.workspaceName || (source === 'codex' ? 'Codex 会话' : 'Antigravity 会话');

    const rawPrompt =
      payload.lastUserInput ||
      payload.prompt ||
      payload.user_prompt ||
      payload.userPrompt ||
      existing?.lastUserPrompt ||
      '';
    const promptTitle = cleanUserPromptTitle(rawPrompt);
    const title = promptTitle || existing?.title || wsName;

    const prevStatus = existing?.status;
    const task: TrackedTask = existing
      ? { ...existing }
      : {
          id: taskId,
          conversationId: convId,
          source,
          title,
          workspacePath: wsPath,
          workspaceName: wsName,
          status: 'running',
          statusDetail: '任务启动中...',
          startedAt: now,
          updatedAt: now,
        };

    task.title = promptTitle || task.title || wsName;
    if (wsPath) {
      task.workspacePath = wsPath;
      task.workspaceName = wsName;
    }
    if (rawPrompt) {
      task.lastUserPrompt = cleanUserPromptTitle(rawPrompt);
    }
    if (env.hostHwnd && env.hostHwnd > 0) {
      task.hostHwnd = env.hostHwnd;
    }
    if (env.hostPid && env.hostPid > 0) {
      task.hostPid = env.hostPid;
    }
    if (env.hostWindowTitle) {
      task.hostWindowTitle = env.hostWindowTitle;
    }
    if (typeof payload.transcriptPath === 'string' && payload.transcriptPath) {
      task.transcriptPath = payload.transcriptPath;
    }
    task.updatedAt = now;

    if (source === 'antigravity') {
      this.applyAntigravityEvent(task, event, payload);
    } else {
      this.applyCodexEvent(task, event, payload);
    }

    this.tasks.set(taskId, task);
    this.emit('changed', this.getTasks());

    if (task.status !== prevStatus) {
      if (task.status === 'needs_input') {
        this.emit('alert', { kind: 'needs_input', task } satisfies TaskAlertEvent);
      } else if (task.status === 'completed') {
        this.emit('alert', { kind: 'completed', task } satisfies TaskAlertEvent);
      } else if (task.status === 'failed') {
        this.emit('alert', { kind: 'failed', task } satisfies TaskAlertEvent);
      } else if (!prevStatus && task.status === 'running') {
        this.emit('alert', { kind: 'started', task } satisfies TaskAlertEvent);
      }
    }

    return task;
  }

  private applyAntigravityEvent(task: TrackedTask, event: string, payload: Record<string, any>): void {
    this.clearApprovalTimer(task.id);

    switch (event) {
      case 'SessionStart':
      case 'PreInvocation':
      case 'PostInvocation': {
        this.pendingPlanFeedback.delete(task.id);
        task.status = 'running';
        task.unreadCompleted = false;
        task.statusDetail = event === 'SessionStart' ? '会话已启动' : '正在思考与规划步骤...';
        break;
      }

      case 'PreToolUse': {
        const toolName = String(payload.toolCall?.name || '');
        const args = payload.toolCall?.args || {};
        task.currentTool = toolName;
        task.unreadCompleted = false;

        if (toolName === 'ask_question') {
          task.status = 'needs_input';
          task.statusDetail = '正在向你提问，等待你的选择';
          return;
        }

        if (args?.ArtifactMetadata?.RequestFeedback === true) {
          this.pendingPlanFeedback.add(task.id);
        }

        task.status = 'running';
        task.statusDetail = describeToolAction('antigravity', toolName, args);
        this.armApprovalWatchdog(task.id, toolName);
        break;
      }

      case 'PostToolUse': {
        const toolName = String(payload.toolCall?.name || '');
        const args = payload.toolCall?.args || {};
        if (args?.ArtifactMetadata?.RequestFeedback === true) {
          this.pendingPlanFeedback.add(task.id);
        }
        task.status = 'running';
        task.currentTool = undefined;
        task.statusDetail = toolName ? `已完成 ${toolName}，继续推理中...` : '工具执行完毕，继续处理中...';
        break;
      }

      case 'Stop': {
        task.currentTool = undefined;
        const reason = String(payload.terminationReason || '');
        const errText = String(payload.error || '').trim();
        const fullyIdle = payload.fullyIdle !== false;

        if (reason === 'ERROR' || errText.length > 0) {
          task.status = 'failed';
          task.statusDetail = errText ? `执行出错: ${errText.slice(0, 40)}` : '任务异常中止';
          task.unreadCompleted = true;
          this.pendingPlanFeedback.delete(task.id);
        } else if (this.pendingPlanFeedback.has(task.id)) {
          this.pendingPlanFeedback.delete(task.id);
          task.status = 'needs_input';
          task.statusDetail = '方案/产物已就绪，等待你审阅并点击继续';
        } else if (!fullyIdle) {
          task.status = 'running';
          task.statusDetail = '主轮次暂歇，后台异步任务仍在运行...';
        } else if (reason === 'USER_CANCELED') {
          task.status = 'completed';
          task.statusDetail = '已由你手动停止';
          task.unreadCompleted = false;
        } else {
          task.status = 'completed';
          task.statusDetail = '任务已全部完成';
          task.unreadCompleted = true;
        }
        break;
      }

      default: {
        task.status = 'running';
        task.statusDetail = event ? `事件: ${event}` : '正在运行...';
      }
    }
  }

  private applyCodexEvent(task: TrackedTask, event: string, payload: Record<string, any>): void {
    this.clearApprovalTimer(task.id);

    switch (event) {
      case 'SessionStart':
      case 'UserPromptSubmit':
      case 'PreModelRequest':
      case 'PostModelRequest':
      case 'SubagentStart': {
        task.status = 'running';
        task.unreadCompleted = false;
        task.statusDetail =
          event === 'UserPromptSubmit'
            ? '已收到指令，正在分析...'
            : event === 'SubagentStart'
              ? '子智能体正在协同处理...'
              : 'Codex 正在思考与生成...';
        break;
      }

      case 'PermissionRequest': {
        task.status = 'needs_input';
        const tool = String(payload.tool_name || payload.toolName || payload.toolCall?.name || '');
        task.statusDetail = tool ? `需要你批准权限: ${tool}` : '需要你批准操作权限';
        break;
      }

      case 'PreToolUse': {
        const toolName = String(payload.tool_name || payload.toolName || payload.toolCall?.name || '工具');
        const args = payload.tool_input || payload.toolInput || payload.toolCall?.args || {};
        task.currentTool = toolName;
        task.status = 'running';
        task.unreadCompleted = false;
        task.statusDetail = describeToolAction('codex', toolName, args);
        break;
      }

      case 'PostToolUse':
      case 'SubagentStop': {
        task.currentTool = undefined;
        task.status = 'running';
        task.statusDetail = '步骤完成，继续处理中...';
        break;
      }

      case 'Interrupt': {
        task.currentTool = undefined;
        task.status = 'completed';
        task.statusDetail = '任务已手动中断';
        task.unreadCompleted = false;
        break;
      }

      case 'Stop':
      case 'SessionEnd': {
        task.currentTool = undefined;
        if (payload.error) {
          task.status = 'failed';
          task.statusDetail = `执行出错: ${String(payload.error).slice(0, 40)}`;
          task.unreadCompleted = true;
        } else {
          task.status = 'completed';
          task.statusDetail = event === 'SessionEnd' ? '会话已结束' : '任务处理完成';
          task.unreadCompleted = true;
        }
        break;
      }

      default: {
        task.status = 'running';
        task.statusDetail = event ? `Codex: ${event}` : 'Codex 正在运行...';
      }
    }
  }

  private armApprovalWatchdog(taskId: string, toolName: string): void {
    const fastTools = new Set([
      'write_file',
      'edit_file',
      'write_to_file',
      'replace_file_content',
      'delete_file',
      'read_file',
      'view_file',
    ]);
    const isFast = fastTools.has(toolName);
    const delayMs = isFast ? 3500 : 8500;

    const timer = setTimeout(() => {
      const current = this.tasks.get(taskId);
      if (!current || current.status !== 'running') return;

      // If transcriptPath was updated very recently, the command is actively streaming rather than blocked on approval.
      if (!isFast && current.transcriptPath) {
        try {
          const stat = fs.statSync(current.transcriptPath);
          if (Date.now() - stat.mtimeMs < 6000) {
            return;
          }
        } catch {
          // ignore missing file
        }
      }

      current.status = 'needs_input';
      current.statusDetail = isFast
        ? `等待你确认文件操作 (${toolName})`
        : `可能正在等待你批准命令 (${toolName})`;
      current.updatedAt = Date.now();
      this.tasks.set(taskId, current);
      this.emit('changed', this.getTasks());
      this.emit('alert', { kind: 'needs_input', task: current } satisfies TaskAlertEvent);
    }, delayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.approvalTimers.set(taskId, timer);
  }

  private clearApprovalTimer(taskId: string): void {
    const t = this.approvalTimers.get(taskId);
    if (t) {
      clearTimeout(t);
      this.approvalTimers.delete(taskId);
    }
  }

  private extractConversationId(source: AgentSource, payload: Record<string, any>): string {
    if (source === 'antigravity') {
      return String(
        payload.rootConversationId ||
          payload.conversationId ||
          payload.session_id ||
          payload.cwd ||
          'antigravity-session',
      );
    }
    return String(
      payload.session_id ||
        payload.sessionId ||
        payload.conversation_id ||
        payload.thread_id ||
        payload.threadId ||
        payload.cwd ||
        'codex-session',
    );
  }

  private extractWorkspacePath(payload: Record<string, any>): string {
    if (Array.isArray(payload.workspacePaths) && payload.workspacePaths.length > 0) {
      return String(payload.workspacePaths[0] || '');
    }
    if (typeof payload.cwd === 'string' && payload.cwd) {
      return payload.cwd;
    }
    if (typeof payload.workspace_path === 'string' && payload.workspace_path) {
      return payload.workspace_path;
    }
    return '';
  }

  /**
   * Fallback ingestion from JSONL session file watcher when hooks haven't reported a session yet
   * or when recovering active sessions upon pet launch.
   */
  public ingestLogSnapshot(info: {
    source: AgentSource;
    conversationId: string;
    title?: string;
    workspacePath?: string;
    status: TaskStatus;
    statusDetail: string;
    transcriptPath?: string;
    updatedAt: number;
  }): void {
    const taskId = `${info.source}:${info.conversationId}`;
    const existing = this.tasks.get(taskId);

    // Never overwrite fresher hook events with older log snapshots
    if (existing && existing.updatedAt >= info.updatedAt - 1000) {
      if (!existing.title && info.title) {
        existing.title = cleanUserPromptTitle(info.title) || existing.title;
        this.emit('changed', this.getTasks());
      }
      return;
    }

    const prevStatus = existing?.status;
    const wsPath = info.workspacePath || existing?.workspacePath || '';
    const wsName =
      extractWorkspaceName(wsPath) ||
      existing?.workspaceName ||
      (info.source === 'codex' ? 'Codex 会话' : 'Antigravity 会话');
    const cleanTitle = cleanUserPromptTitle(info.title);

    const next: TrackedTask = {
      id: taskId,
      conversationId: info.conversationId,
      source: info.source,
      title: cleanTitle || existing?.title || wsName,
      workspacePath: wsPath,
      workspaceName: wsName,
      status: info.status,
      statusDetail: info.statusDetail,
      lastUserPrompt: cleanTitle || existing?.lastUserPrompt,
      hostHwnd: existing?.hostHwnd,
      hostPid: existing?.hostPid,
      hostWindowTitle: existing?.hostWindowTitle,
      transcriptPath: info.transcriptPath || existing?.transcriptPath,
      startedAt: existing?.startedAt || info.updatedAt,
      updatedAt: info.updatedAt,
      unreadCompleted:
        (info.status === 'completed' || info.status === 'failed') && prevStatus === 'running'
          ? true
          : existing?.unreadCompleted,
    };

    this.tasks.set(taskId, next);
    this.emit('changed', this.getTasks());

    if (prevStatus && prevStatus !== next.status) {
      if (next.status === 'needs_input') {
        this.emit('alert', { kind: 'needs_input', task: next } satisfies TaskAlertEvent);
      } else if (next.status === 'completed') {
        this.emit('alert', { kind: 'completed', task: next } satisfies TaskAlertEvent);
      } else if (next.status === 'failed') {
        this.emit('alert', { kind: 'failed', task: next } satisfies TaskAlertEvent);
      }
    }
  }

  public markTaskRead(taskId: string): void {
    const t = this.tasks.get(taskId);
    if (t && (t.unreadCompleted || t.status === 'needs_input')) {
      t.unreadCompleted = false;
      this.tasks.set(taskId, t);
      this.emit('changed', this.getTasks());
    }
  }

  public dismissTask(taskId: string): void {
    this.clearApprovalTimer(taskId);
    this.pendingPlanFeedback.delete(taskId);
    if (this.tasks.delete(taskId)) {
      this.emit('changed', this.getTasks());
    }
  }

  public clearFinishedTasks(): void {
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'completed' || task.status === 'failed') {
        this.clearApprovalTimer(id);
        this.tasks.delete(id);
      }
    }
    this.emit('changed', this.getTasks());
  }

  public dispose(): void {
    for (const timer of this.approvalTimers.values()) {
      clearTimeout(timer);
    }
    this.approvalTimers.clear();
  }
}
