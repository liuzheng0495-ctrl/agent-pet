import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { AppSettings, TrackedTask } from '../shared/types';

export interface JumpResult {
  ok: boolean;
  reason?: string;
  matchedTitle?: string;
  searched?: boolean;
}

export class WindowJumper {
  constructor(private readonly win32HelperExePath: string) {}

  public jumpToTask(task: TrackedTask, jumpMode: AppSettings['jumpMode']): Promise<JumpResult> {
    if (process.platform !== 'win32' || !fs.existsSync(this.win32HelperExePath)) {
      return Promise.resolve({
        ok: false,
        reason: process.platform !== 'win32' ? '仅在 Windows 系统下支持原生窗口跳转' : '未找到 pet-win32.exe 助手',
      });
    }

    const args: string[] = ['focus', '--source', task.source];
    if (task.hostHwnd && task.hostHwnd > 0) {
      args.push('--hwnd', String(task.hostHwnd));
    }
    if (task.hostPid && task.hostPid > 0) {
      args.push('--pid', String(task.hostPid));
    }
    if (task.workspacePath) {
      args.push('--workspace', task.workspacePath);
    }

    const searchQuery = (task.lastUserPrompt || task.title || task.workspaceName || '').trim();
    const shouldSearch = jumpMode === 'focus_and_search' || jumpMode === 'focus_and_enter';
    const shouldEnter = jumpMode === 'focus_and_enter';

    if (shouldSearch && searchQuery) {
      args.push('--query', searchQuery, '--auto-search=true');
      if (shouldEnter) {
        args.push('--auto-enter=true');
      }
    }

    return new Promise((resolve) => {
      execFile(
        this.win32HelperExePath,
        args,
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => {
          if (err && !stdout) {
            resolve({ ok: false, reason: err.message });
            return;
          }
          try {
            const parsed = JSON.parse(String(stdout).trim());
            resolve({
              ok: Boolean(parsed.ok),
              reason: parsed.reason,
              matchedTitle: parsed.matchedTitle,
              searched: Boolean(parsed.searched),
            });
          } catch {
            resolve({ ok: false, reason: '解析窗口跳转结果失败' });
          }
        },
      );
    });
  }
}
