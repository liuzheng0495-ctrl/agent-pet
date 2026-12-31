import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  AppSettings,
  AppSnapshot,
  DEFAULT_SETTINGS,
  TrackedTask,
} from '../shared/types';
import { LocalEventServer } from './event-server';
import { HookInstaller, resolveDefaultInstallerPaths } from './hook-installer';
import { LogWatcher } from './log-watcher';
import { PetManager } from './pet-manager';
import { TaskAlertEvent, TaskTracker } from './task-tracker';
import { WindowJumper } from './window-jumper';

const PET_WIN_WIDTH = 340;
const PET_WIN_HEIGHT = 400;
const PANEL_WIN_WIDTH = 460;
const PANEL_WIN_HEIGHT = 640;

let petWindow: BrowserWindow | null = null;
let panelWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

let settings: AppSettings = { ...DEFAULT_SETTINGS };
let tracker: TaskTracker;
let eventServer: LocalEventServer;
let hookInstaller: HookInstaller;
let logWatcher: LogWatcher;
let petManager: PetManager;
let windowJumper: WindowJumper;

// Drag & roaming state
let isDragging = false;
let isPetInteractive = false;
let dragTimer: NodeJS.Timeout | null = null;
let dragStartCursor = { x: 0, y: 0 };
let dragStartWin = { x: 0, y: 0 };

let roamDir: -1 | 0 | 1 = 0;
let roamTargetRemaining = 0;
let roamCooldownTicks = 25;

function getResourceDirs() {
  if (app.isPackaged) {
    return {
      binDir: path.join(process.resourcesPath, 'bin'),
      builtinPetsDir: path.join(process.resourcesPath, 'builtin-pets'),
      iconsDir: path.join(process.resourcesPath, 'icons'),
    };
  }
  const devRes = path.resolve(__dirname, '../../resources');
  return {
    binDir: path.join(devRes, 'bin'),
    builtinPetsDir: path.join(devRes, 'builtin-pets'),
    iconsDir: devRes,
  };
}

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings(): AppSettings {
  const file = getSettingsPath();
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return { ...DEFAULT_SETTINGS, ...raw };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(): void {
  try {
    const file = getSettingsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2), 'utf-8');
  } catch {
    // ignore
  }
}

function buildSnapshot(): AppSnapshot {
  const pets = petManager.listPets();
  const activePet = petManager.getPetOrDefault(settings.activePetId);
  if (settings.activePetId !== activePet.id) {
    settings.activePetId = activePet.id;
  }
  return {
    tasks: tracker.getTasks(),
    pets,
    activePet,
    settings,
    hookStatus: hookInstaller.getStatus(eventServer.getPort()),
  };
}

function broadcastSnapshot(): void {
  const snap = buildSnapshot();
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('app:snapshot', snap);
  }
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('app:snapshot', snap);
  }
  refreshTrayMenu(snap.tasks);
}

function broadcastTasks(tasks: TrackedTask[]): void {
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('tasks:changed', tasks);
  }
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('tasks:changed', tasks);
  }
  refreshTrayMenu(tasks);
}

function broadcastAlert(alert: TaskAlertEvent): void {
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send('tasks:alert', alert);
  }
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('tasks:alert', alert);
  }
}

function clampToWorkArea(x: number, y: number): { x: number; y: number } {
  const display = screen.getDisplayNearestPoint({ x: x + PET_WIN_WIDTH / 2, y: y + PET_WIN_HEIGHT / 2 });
  const wa = display.workArea;
  const clampedX = Math.max(wa.x - 40, Math.min(wa.x + wa.width - PET_WIN_WIDTH + 40, Math.round(x)));
  const clampedY = Math.max(wa.y - 20, Math.min(wa.y + wa.height - PET_WIN_HEIGHT + 10, Math.round(y)));
  return { x: clampedX, y: clampedY };
}

function createPetWindow(): void {
  const { iconsDir } = getResourceDirs();
  const primary = screen.getPrimaryDisplay().workArea;
  const initialPos = settings.petPosition
    ? clampToWorkArea(settings.petPosition.x, settings.petPosition.y)
    : {
        x: primary.x + primary.width - PET_WIN_WIDTH - 36,
        y: primary.y + primary.height - PET_WIN_HEIGHT - 12,
      };

  petWindow = new BrowserWindow({
    width: PET_WIN_WIDTH,
    height: PET_WIN_HEIGHT,
    x: initialPos.x,
    y: initialPos.y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: settings.alwaysOnTop,
    icon: path.join(iconsDir, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  if (settings.alwaysOnTop) {
    petWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  petWindow.setIgnoreMouseEvents(true, { forward: true });
  isPetInteractive = false;

  petWindow.loadFile(path.join(__dirname, '../renderer/pet.html'));

  petWindow.on('closed', () => {
    petWindow = null;
  });
}

function openOrTogglePanelWindow(forceOpen = false): void {
  const { iconsDir } = getResourceDirs();

  if (panelWindow && !panelWindow.isDestroyed()) {
    if (panelWindow.isVisible() && !forceOpen) {
      panelWindow.hide();
      return;
    }
    positionPanelNearPet();
    panelWindow.show();
    panelWindow.focus();
    return;
  }

  panelWindow = new BrowserWindow({
    width: PANEL_WIN_WIDTH,
    height: PANEL_WIN_HEIGHT,
    frame: false,
    transparent: false,
    backgroundColor: '#0f141c',
    resizable: true,
    minWidth: 400,
    minHeight: 520,
    show: false,
    icon: path.join(iconsDir, 'icon.png'),
    title: 'AgentPet 桌宠助手 · 任务与控制中心',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  positionPanelNearPet();
  panelWindow.loadFile(path.join(__dirname, '../renderer/panel.html'));

  panelWindow.once('ready-to-show', () => {
    panelWindow?.show();
    panelWindow?.focus();
  });

  panelWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      panelWindow?.hide();
    }
  });
}

function positionPanelNearPet(): void {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  if (!petWindow || petWindow.isDestroyed()) {
    panelWindow.center();
    return;
  }
  const pb = petWindow.getBounds();
  const display = screen.getDisplayNearestPoint({ x: pb.x + pb.width / 2, y: pb.y + pb.height / 2 });
  const wa = display.workArea;

  let targetX = pb.x - PANEL_WIN_WIDTH - 12;
  if (targetX < wa.x + 12) {
    targetX = Math.min(wa.x + wa.width - PANEL_WIN_WIDTH - 12, pb.x + pb.width + 12);
  }
  targetX = Math.max(wa.x + 12, Math.min(wa.x + wa.width - PANEL_WIN_WIDTH - 12, targetX));

  let targetY = pb.y + pb.height - PANEL_WIN_HEIGHT;
  targetY = Math.max(wa.y + 12, Math.min(wa.y + wa.height - PANEL_WIN_HEIGHT - 12, targetY));

  panelWindow.setPosition(Math.round(targetX), Math.round(targetY));
}

function summonPetToPrimaryDisplay(): void {
  if (!petWindow || petWindow.isDestroyed()) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const pos = {
    x: wa.x + Math.round((wa.width - PET_WIN_WIDTH) / 2),
    y: wa.y + wa.height - PET_WIN_HEIGHT - 24,
  };
  petWindow.setPosition(pos.x, pos.y);
  petWindow.show();
  if (settings.alwaysOnTop) {
    petWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  settings.petPosition = pos;
  saveSettings();
}

function setupTray(): void {
  const { iconsDir } = getResourceDirs();
  const trayIconPath = fs.existsSync(path.join(iconsDir, 'icon.ico')) && process.platform === 'win32'
    ? path.join(iconsDir, 'icon.ico')
    : path.join(iconsDir, 'tray.png');

  const img = nativeImage.createFromPath(trayIconPath);
  tray = new Tray(img);
  tray.setToolTip('AgentPet 桌宠助手 · 监听 Codex 与 Antigravity');

  tray.on('click', () => {
    openOrTogglePanelWindow();
  });

  refreshTrayMenu(tracker.getTasks());
}

function refreshTrayMenu(tasks: TrackedTask[]): void {
  if (!tray) return;
  const runningCount = tasks.filter((t) => t.status === 'running').length;
  const waitingCount = tasks.filter((t) => t.status === 'needs_input').length;

  let tip = 'AgentPet 桌宠助手';
  if (waitingCount > 0 || runningCount > 0) {
    tip += ` · ${waitingCount} 待交互 / ${runningCount} 进行中`;
  } else {
    tip += ' · 待命中';
  }
  tray.setToolTip(tip);

  const petVisible = Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible());

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `AgentPet (${waitingCount} 待交互 · ${runningCount} 进行中)`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: '打开任务与控制面板',
      click: () => openOrTogglePanelWindow(true),
    },
    {
      label: petVisible ? '隐藏桌面宠物' : '显示桌面宠物',
      click: () => {
        if (!petWindow || petWindow.isDestroyed()) {
          createPetWindow();
          return;
        }
        if (petWindow.isVisible()) {
          petWindow.hide();
        } else {
          petWindow.show();
        }
        refreshTrayMenu(tracker.getTasks());
      },
    },
    {
      label: '召唤回主屏幕下方',
      click: () => summonPetToPrimaryDisplay(),
    },
    {
      label: settings.autoWalk ? '暂停桌面自动散步' : '开启桌面自动散步',
      click: () => {
        settings.autoWalk = !settings.autoWalk;
        if (!settings.autoWalk) roamDir = 0;
        saveSettings();
        broadcastSnapshot();
      },
    },
    {
      label: settings.alwaysOnTop ? '✓ 保持窗口置顶' : '保持窗口置顶',
      click: () => {
        settings.alwaysOnTop = !settings.alwaysOnTop;
        if (petWindow && !petWindow.isDestroyed()) {
          petWindow.setAlwaysOnTop(settings.alwaysOnTop, settings.alwaysOnTop ? 'screen-saver' : 'normal');
        }
        saveSettings();
        broadcastSnapshot();
      },
    },
    { type: 'separator' },
    {
      label: '一键配置/修复 Codex & Antigravity 监听',
      click: () => {
        hookInstaller.installAll(eventServer.getPort());
        broadcastSnapshot();
      },
    },
    {
      label: '模拟测试任务提醒效果',
      click: () => runDemoSimulation(),
    },
    { type: 'separator' },
    {
      label: '退出 AgentPet',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

/**
 * Shared 80ms ticker driving:
 * 1. Global cursor position streaming to the pet renderer (for V2 16-sector cursor gaze & Windows click-through recovery watchdog)
 * 2. Gentle horizontal desktop roaming when idle & autoWalk is enabled
 */
function startDesktopTicker(): void {
  let tickCount = 0;
  const timer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
    tickCount++;

    const bounds = petWindow.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const insideWindow =
      cursor.x >= bounds.x &&
      cursor.x <= bounds.x + bounds.width &&
      cursor.y >= bounds.y &&
      cursor.y <= bounds.y + bounds.height;

    // Re-arm Windows click-through forwarding periodically when idle & cursor is outside
    if (!isDragging && !isPetInteractive && !insideWindow && tickCount % 25 === 0) {
      petWindow.setIgnoreMouseEvents(true, { forward: true });
    }

    // Roaming logic: only roam when autoWalk is ON, not dragging, cursor not hovering, and no active/urgent tasks
    const tasks = tracker.getTasks();
    const hasBusyOrUrgent = tasks.some(
      (t) => t.status === 'running' || t.status === 'needs_input',
    );

    if (!settings.autoWalk || isDragging || insideWindow || hasBusyOrUrgent) {
      roamDir = 0;
      roamTargetRemaining = 0;
    } else {
      if (roamDir === 0) {
        if (roamCooldownTicks > 0) {
          roamCooldownTicks--;
        } else {
          roamDir = Math.random() < 0.5 ? -1 : 1;
          roamTargetRemaining = 80 + Math.floor(Math.random() * 140);
          roamCooldownTicks = 60 + Math.floor(Math.random() * 100);
        }
      } else {
        const display = screen.getDisplayNearestPoint({
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2,
        });
        const wa = display.workArea;
        const step = 2 * roamDir;
        const nextX = bounds.x + step;
        const minX = wa.x + 8;
        const maxX = wa.x + wa.width - bounds.width - 8;

        if (nextX <= minX || nextX >= maxX) {
          roamDir = (roamDir * -1) as -1 | 1;
        } else {
          petWindow.setPosition(nextX, bounds.y);
          settings.petPosition = { x: nextX, y: bounds.y };
        }

        roamTargetRemaining -= Math.abs(step);
        if (roamTargetRemaining <= 0) {
          roamDir = 0;
        }
      }
    }

    // Send cursor coordinates + walking direction at ~12.5 Hz
    const freshBounds = petWindow.getBounds();
    petWindow.webContents.send('pet:cursor-point', {
      relX: cursor.x - freshBounds.x,
      relY: cursor.y - freshBounds.y,
      insideWindow,
      walkingDir: roamDir,
    });
  }, 80);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

async function runDemoSimulation(): Promise<void> {
  const demoId = `demo-${Date.now().toString().slice(-4)}`;
  tracker.handleHookEnvelope({
    source: 'antigravity',
    hookEvent: 'PreToolUse',
    payload: {
      conversationId: demoId,
      cwd: 'C:\\Projects\\mozhu-demo',
      lastUserInput: '演示：重构登录鉴权模块并跑通单元测试',
      toolCall: {
        name: 'run_command',
        args: { toolAction: '正在运行单元测试 npm test...' },
      },
    },
  });

  setTimeout(() => {
    tracker.handleHookEnvelope({
      source: 'codex',
      hookEvent: 'PermissionRequest',
      payload: {
        session_id: `codex-${demoId}`,
        cwd: 'C:\\Projects\\backend-api',
        prompt: '演示：升级数据库迁移脚本并验证兼容性',
        tool_name: 'Bash (数据库迁移确认)',
      },
    });
  }, 2600);

  setTimeout(() => {
    tracker.handleHookEnvelope({
      source: 'antigravity',
      hookEvent: 'Stop',
      payload: {
        conversationId: demoId,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
      },
    });
  }, 5400);
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-snapshot', () => buildSnapshot());

  ipcMain.handle('app:update-settings', (_e, patch: Partial<AppSettings>) => {
    settings = { ...settings, ...patch };
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.setAlwaysOnTop(
        settings.alwaysOnTop,
        settings.alwaysOnTop ? 'screen-saver' : 'normal',
      );
    }
    if (!settings.autoWalk) {
      roamDir = 0;
    }
    saveSettings();
    broadcastSnapshot();
    return buildSnapshot();
  });

  ipcMain.handle('pets:select', (_e, petId: string) => {
    const chosen = petManager.getPetOrDefault(petId);
    settings.activePetId = chosen.id;
    saveSettings();
    broadcastSnapshot();
    return buildSnapshot();
  });

  ipcMain.handle('pets:import-dialog', async (_e, kind: 'file' | 'folder') => {
    const res = await dialog.showOpenDialog({
      title: kind === 'folder' ? '选择包含 pet.json / spritesheet.webp 的宠物文件夹' : '导入 .petpack / .zip 宠物包或自定义图集',
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile'],
      filters:
        kind === 'folder'
          ? undefined
          : [
              {
                name: '桌面宠物包与图集 (.petpack, .zip, .webp, .png, .gif, .svg)',
                extensions: ['petpack', 'zip', 'webp', 'png', 'gif', 'svg'],
              },
            ],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false };
    }
    try {
      const imported = petManager.importPetFromPath(res.filePaths[0]);
      settings.activePetId = imported.id;
      saveSettings();
      broadcastSnapshot();
      return { ok: true, snapshot: buildSnapshot() };
    } catch (err: any) {
      return { ok: false, error: err?.message || '导入失败' };
    }
  });

  ipcMain.handle('pets:remove', (_e, petId: string) => {
    petManager.removeImportedPet(petId);
    const active = petManager.getPetOrDefault(settings.activePetId);
    settings.activePetId = active.id;
    saveSettings();
    broadcastSnapshot();
    return buildSnapshot();
  });

  ipcMain.handle('hooks:install', () => {
    const status = hookInstaller.installAll(eventServer.getPort());
    broadcastSnapshot();
    return status;
  });

  ipcMain.handle('hooks:uninstall', () => {
    const status = hookInstaller.uninstallAll(eventServer.getPort());
    broadcastSnapshot();
    return status;
  });

  ipcMain.handle('tasks:jump', async (_e, taskId: string) => {
    const task = tracker.getTasks().find((t) => t.id === taskId);
    if (!task) {
      return { ok: false, reason: '未找到该任务记录' };
    }
    tracker.markTaskRead(taskId);
    return windowJumper.jumpToTask(task, settings.jumpMode);
  });

  ipcMain.handle('tasks:dismiss', (_e, taskId: string) => {
    tracker.dismissTask(taskId);
  });

  ipcMain.handle('tasks:mark-read', (_e, taskId: string) => {
    tracker.markTaskRead(taskId);
  });

  ipcMain.handle('tasks:clear-finished', () => {
    tracker.clearFinishedTasks();
  });

  ipcMain.handle('tasks:simulate-demo', async () => {
    await runDemoSimulation();
  });

  ipcMain.handle('app:open-path', async (_e, targetPath: string) => {
    if (!targetPath) return;
    const dir = fs.existsSync(targetPath)
      ? fs.statSync(targetPath).isDirectory()
        ? targetPath
        : path.dirname(targetPath)
      : path.dirname(targetPath);
    if (fs.existsSync(dir)) {
      await shell.openPath(dir);
    }
  });

  ipcMain.on('panel:toggle', () => {
    openOrTogglePanelWindow(false);
  });

  ipcMain.on('panel:close', () => {
    panelWindow?.hide();
  });

  ipcMain.on('pet:summon-center', () => {
    summonPetToPrimaryDisplay();
  });

  ipcMain.on('pet:set-interactive', (_e, interactive: boolean) => {
    if (!petWindow || petWindow.isDestroyed()) return;
    if (isDragging) return;
    if (isPetInteractive === interactive) return;
    isPetInteractive = interactive;
    if (interactive) {
      petWindow.setIgnoreMouseEvents(false);
    } else {
      petWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  });

  ipcMain.on('pet:drag-start', () => {
    if (!petWindow || petWindow.isDestroyed()) return;
    isDragging = true;
    roamDir = 0;
    petWindow.setIgnoreMouseEvents(false);
    dragStartCursor = screen.getCursorScreenPoint();
    const b = petWindow.getBounds();
    dragStartWin = { x: b.x, y: b.y };

    if (dragTimer) clearInterval(dragTimer);
    dragTimer = setInterval(() => {
      if (!isDragging || !petWindow || petWindow.isDestroyed()) return;
      const cur = screen.getCursorScreenPoint();
      const nx = dragStartWin.x + (cur.x - dragStartCursor.x);
      const ny = dragStartWin.y + (cur.y - dragStartCursor.y);
      petWindow.setPosition(nx, ny);
    }, 16);
  });

  ipcMain.on('pet:drag-end', () => {
    isDragging = false;
    if (dragTimer) {
      clearInterval(dragTimer);
      dragTimer = null;
    }
    if (petWindow && !petWindow.isDestroyed()) {
      const b = petWindow.getBounds();
      settings.petPosition = clampToWorkArea(b.x, b.y);
      petWindow.setPosition(settings.petPosition.x, settings.petPosition.y);
      saveSettings();
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.show();
    }
    openOrTogglePanelWindow(true);
  });

  app.whenReady().then(async () => {
    settings = loadSettings();
    const { binDir, builtinPetsDir } = getResourceDirs();

    tracker = new TaskTracker();
    eventServer = new LocalEventServer(tracker);
    const port = await eventServer.start(47821);

    const installerPaths = resolveDefaultInstallerPaths(binDir);
    hookInstaller = new HookInstaller(installerPaths);
    hookInstaller.ensureStableBinaryAndServerConfig(port);

    if (settings.autoInstallHooksOnStart) {
      try {
        hookInstaller.installAll(port);
      } catch {
        // Non-fatal; user can re-trigger from Control Panel
      }
    }

    petManager = new PetManager(
      builtinPetsDir,
      path.join(app.getPath('userData'), 'pets'),
    );
    windowJumper = new WindowJumper(path.join(binDir, 'pet-win32.exe'));

    tracker.on('changed', (tasks: TrackedTask[]) => broadcastTasks(tasks));
    tracker.on('alert', (alert: TaskAlertEvent) => broadcastAlert(alert));

    registerIpcHandlers();
    createPetWindow();
    setupTray();

    logWatcher = new LogWatcher(tracker);
    logWatcher.start(3500);
    startDesktopTicker();

    screen.on('display-removed', () => summonPetToPrimaryDisplay());
    screen.on('display-metrics-changed', () => {
      if (petWindow && !petWindow.isDestroyed()) {
        const b = petWindow.getBounds();
        const clamped = clampToWorkArea(b.x, b.y);
        petWindow.setPosition(clamped.x, clamped.y);
      }
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    logWatcher?.stop();
    eventServer?.stop();
    tracker?.dispose();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
