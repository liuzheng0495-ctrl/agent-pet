import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HookStatusInfo } from '../shared/types';

export const ANTIGRAVITY_HOOK_KEY = 'agent-desktop-pet';
export const CODEX_HOOK_MARKER = 'pet-hook.exe';

export interface HookInstallerPaths {
  homeDir: string;
  bundledHookExe: string;
  stableHookExe: string;
  serverJsonPath: string;
  antigravityHooksPath: string;
  codexHooksPath: string;
}

export function resolveDefaultInstallerPaths(
  bundledBinDir: string,
  homeDir: string = os.homedir(),
): HookInstallerPaths {
  const agentPetHome = path.join(homeDir, '.agent-pet');
  return {
    homeDir,
    bundledHookExe: path.join(bundledBinDir, 'pet-hook.exe'),
    stableHookExe: path.join(agentPetHome, 'bin', 'pet-hook.exe'),
    serverJsonPath: path.join(agentPetHome, 'server.json'),
    antigravityHooksPath: path.join(homeDir, '.gemini', 'config', 'hooks.json'),
    codexHooksPath: path.join(homeDir, '.codex', 'hooks.json'),
  };
}

function readJsonObjectSafe(filePath: string): Record<string, any> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = fs.readFileSync(filePath, 'utf-8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Backup broken file before overwriting so user data is never lost
    try {
      fs.copyFileSync(filePath, `${filePath}.bak-${Date.now()}`);
    } catch {
      // ignore
    }
  }
  return {};
}

function writeJsonAtomic(filePath: string, obj: Record<string, any>): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, filePath);
}

function buildHookCmd(exePath: string, source: 'antigravity' | 'codex', event: string): string {
  // Always quote executable path so spaces in Windows usernames work through cmd.exe and CreateProcess
  return `"${exePath}" --source ${source} --event ${event}`;
}

export class HookInstaller {
  constructor(private readonly paths: HookInstallerPaths) {}

  public ensureStableBinaryAndServerConfig(port: number): void {
    const binDir = path.dirname(this.paths.stableHookExe);
    fs.mkdirSync(binDir, { recursive: true });

    if (fs.existsSync(this.paths.bundledHookExe)) {
      try {
        fs.copyFileSync(this.paths.bundledHookExe, this.paths.stableHookExe);
      } catch {
        // Might be locked briefly by an active hook invocation; existing copy is already valid
      }
    }

    writeJsonAtomic(this.paths.serverJsonPath, {
      port,
      updatedAt: Date.now(),
    });
  }

  public getStatus(port: number): HookStatusInfo {
    const agObj = readJsonObjectSafe(this.paths.antigravityHooksPath);
    const agInstalled = Boolean(
      agObj[ANTIGRAVITY_HOOK_KEY] && agObj[ANTIGRAVITY_HOOK_KEY].enabled !== false,
    );

    const cxObj = readJsonObjectSafe(this.paths.codexHooksPath);
    const cxHooks = cxObj.hooks && typeof cxObj.hooks === 'object' ? cxObj.hooks : {};
    const cxInstalled = Object.values(cxHooks).some(
      (groups) =>
        Array.isArray(groups) &&
        groups.some(
          (g: any) =>
            Array.isArray(g?.hooks) &&
            g.hooks.some(
              (h: any) =>
                typeof h?.command === 'string' && h.command.includes(CODEX_HOOK_MARKER),
            ),
        ),
    );

    return {
      antigravityInstalled: agInstalled,
      antigravityConfigPath: this.paths.antigravityHooksPath,
      codexInstalled: cxInstalled,
      codexConfigPath: this.paths.codexHooksPath,
      hookBinaryPath: this.paths.stableHookExe,
      serverPort: port,
    };
  }

  public installAll(port: number): HookStatusInfo {
    this.ensureStableBinaryAndServerConfig(port);
    this.installAntigravityHooks();
    this.installCodexHooks();
    return this.getStatus(port);
  }

  public installAntigravityHooks(): void {
    const exe = this.paths.stableHookExe;
    const root = readJsonObjectSafe(this.paths.antigravityHooksPath);

    // Official Antigravity hooks.json format:
    // PreToolUse & PostToolUse take [{ matcher, hooks: [...] }],
    // SessionStart, PreInvocation, Stop take [{ type, command, timeout }] directly.
    root[ANTIGRAVITY_HOOK_KEY] = {
      enabled: true,
      SessionStart: [
        {
          type: 'command',
          command: buildHookCmd(exe, 'antigravity', 'SessionStart'),
          timeout: 5,
        },
      ],
      PreInvocation: [
        {
          type: 'command',
          command: buildHookCmd(exe, 'antigravity', 'PreInvocation'),
          timeout: 5,
        },
      ],
      PreToolUse: [
        {
          matcher: '.*',
          hooks: [
            {
              type: 'command',
              command: buildHookCmd(exe, 'antigravity', 'PreToolUse'),
              timeout: 5,
            },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: '.*',
          hooks: [
            {
              type: 'command',
              command: buildHookCmd(exe, 'antigravity', 'PostToolUse'),
              timeout: 5,
            },
          ],
        },
      ],
      Stop: [
        {
          type: 'command',
          command: buildHookCmd(exe, 'antigravity', 'Stop'),
          timeout: 5,
        },
      ],
    };

    writeJsonAtomic(this.paths.antigravityHooksPath, root);
  }

  public installCodexHooks(): void {
    const exe = this.paths.stableHookExe;
    const root = readJsonObjectSafe(this.paths.codexHooksPath);
    if (!root.hooks || typeof root.hooks !== 'object' || Array.isArray(root.hooks)) {
      root.hooks = {};
    }

    // First strip existing MoZhu entries so re-installing stays idempotent
    this.stripCodexMoZhuEntries(root.hooks);

    const eventsWithMatcher: Array<{ event: string; timeout: number }> = [
      { event: 'SessionStart', timeout: 3 },
      { event: 'PreToolUse', timeout: 3 },
      { event: 'PermissionRequest', timeout: 3 },
      { event: 'PostToolUse', timeout: 3 },
    ];

    // Note: Codex Interrupt and SessionEnd enforce a max timeout of 3s (default 1s)
    const eventsWithoutMatcher: Array<{ event: string; timeout: number }> = [
      { event: 'UserPromptSubmit', timeout: 3 },
      { event: 'Stop', timeout: 3 },
      { event: 'Interrupt', timeout: 2 },
      { event: 'SessionEnd', timeout: 2 },
    ];

    for (const { event, timeout } of eventsWithMatcher) {
      if (!Array.isArray(root.hooks[event])) {
        root.hooks[event] = [];
      }
      root.hooks[event].push({
        matcher: '.*',
        hooks: [
          {
            type: 'command',
            command: buildHookCmd(exe, 'codex', event),
            timeout,
          },
        ],
      });
    }

    for (const { event, timeout } of eventsWithoutMatcher) {
      if (!Array.isArray(root.hooks[event])) {
        root.hooks[event] = [];
      }
      root.hooks[event].push({
        hooks: [
          {
            type: 'command',
            command: buildHookCmd(exe, 'codex', event),
            timeout,
          },
        ],
      });
    }

    writeJsonAtomic(this.paths.codexHooksPath, root);
  }

  public uninstallAll(port: number): HookStatusInfo {
    if (fs.existsSync(this.paths.antigravityHooksPath)) {
      const ag = readJsonObjectSafe(this.paths.antigravityHooksPath);
      delete ag[ANTIGRAVITY_HOOK_KEY];
      writeJsonAtomic(this.paths.antigravityHooksPath, ag);
    }

    if (fs.existsSync(this.paths.codexHooksPath)) {
      const cx = readJsonObjectSafe(this.paths.codexHooksPath);
      if (cx.hooks && typeof cx.hooks === 'object') {
        this.stripCodexMoZhuEntries(cx.hooks);
      }
      writeJsonAtomic(this.paths.codexHooksPath, cx);
    }

    return this.getStatus(port);
  }

  private stripCodexMoZhuEntries(hooksMap: Record<string, any>): void {
    for (const key of Object.keys(hooksMap)) {
      const arr = hooksMap[key];
      if (!Array.isArray(arr)) continue;
      const filtered = arr
        .map((group: any) => {
          if (!group || !Array.isArray(group.hooks)) return group;
          const remaining = group.hooks.filter(
            (h: any) => !(typeof h?.command === 'string' && h.command.includes(CODEX_HOOK_MARKER)),
          );
          return { ...group, hooks: remaining };
        })
        .filter((group: any) => !Array.isArray(group?.hooks) || group.hooks.length > 0);

      if (filtered.length > 0) {
        hooksMap[key] = filtered;
      } else {
        delete hooksMap[key];
      }
    }
  }
}
