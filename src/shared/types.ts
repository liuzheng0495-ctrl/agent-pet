export type AgentSource = 'antigravity' | 'codex';

export type TaskStatus =
  | 'running'
  | 'needs_input'
  | 'completed'
  | 'failed';

export type PetAnimationState =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review';

export interface TrackedTask {
  id: string; // e.g. "antigravity:<convId>" or "codex:<sessionId>"
  conversationId: string;
  source: AgentSource;
  title: string;
  workspacePath: string;
  workspaceName: string;
  status: TaskStatus;
  statusDetail: string; // e.g. "正在执行命令: npm test" or "等待权限确认"
  currentTool?: string;
  lastUserPrompt?: string;
  hostHwnd?: number;
  hostPid?: number;
  hostWindowTitle?: string;
  transcriptPath?: string;
  startedAt: number;
  updatedAt: number;
  unreadCompleted?: boolean;
}

export interface GazeAnchor {
  x: number;
  y: number;
}

export interface PetManifest {
  id: string;
  displayName: string;
  description?: string;
  spritesheetPath: string;
  spriteVersionNumber?: 1 | 2;
  gazeAnchor?: GazeAnchor;
  customSingleImage?: boolean; // true when user imports a custom GIF / PNG image
}

export interface InstalledPetInfo {
  id: string;
  displayName: string;
  description: string;
  sourceKind: 'builtin' | 'codex-local' | 'imported';
  version: 1 | 2;
  customSingleImage: boolean;
  gazeAnchor: GazeAnchor;
  spritesheetUrl: string; // file:// URL safe for local renderer
  dirPath: string;
}

export interface HookStatusInfo {
  antigravityInstalled: boolean;
  antigravityConfigPath: string;
  codexInstalled: boolean;
  codexConfigPath: string;
  hookBinaryPath: string;
  serverPort: number;
}

export interface AppSettings {
  activePetId: string;
  petScale: number; // 0.5, 0.75, 1.0, 1.25
  alwaysOnTop: boolean;
  autoWalk: boolean;
  gazeFollowCursor: boolean;
  soundEnabled: boolean;
  soundVolume: number; // 0..1
  horizontalFlip: boolean;
  autoInstallHooksOnStart: boolean;
  jumpMode: 'focus_and_search' | 'focus_and_enter' | 'focus_only';
  showFloatingHud: boolean;
  petPosition?: { x: number; y: number };
}

export const DEFAULT_SETTINGS: AppSettings = {
  activePetId: 'mozhu',
  petScale: 0.85,
  alwaysOnTop: true,
  autoWalk: true,
  gazeFollowCursor: true,
  soundEnabled: true,
  soundVolume: 0.7,
  horizontalFlip: false,
  autoInstallHooksOnStart: true,
  jumpMode: 'focus_and_search',
  showFloatingHud: true,
};

export interface AppSnapshot {
  tasks: TrackedTask[];
  pets: InstalledPetInfo[];
  activePet: InstalledPetInfo;
  settings: AppSettings;
  hookStatus: HookStatusInfo;
}
