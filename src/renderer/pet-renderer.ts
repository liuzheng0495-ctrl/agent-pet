import type { MoZhuBridgeAPI } from '../main/preload';
import {
  CODEX_ATLAS_COLS,
  CODEX_SPRITE_ROWS,
  computeV2GazeCell,
  deriveAggregatePetState,
  getAtlasRowCount,
} from '../shared/pet-spec';
import {
  AppSettings,
  AppSnapshot,
  DEFAULT_SETTINGS,
  InstalledPetInfo,
  PetAnimationState,
  TrackedTask,
} from '../shared/types';

declare global {
  interface Window {
    mozhuAPI: MoZhuBridgeAPI;
  }
}

const api = window.mozhuAPI;

const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const singleImgEl = document.getElementById('single-img-pet') as HTMLImageElement;
const spriteStage = document.getElementById('sprite-stage') as HTMLDivElement;

const speechBubble = document.getElementById('speech-bubble') as HTMLDivElement;
const bubbleSource = document.getElementById('bubble-source') as HTMLSpanElement;
const bubbleStatus = document.getElementById('bubble-status') as HTMLSpanElement;
const bubbleTitle = document.getElementById('bubble-title') as HTMLDivElement;
const bubbleDetail = document.getElementById('bubble-detail') as HTMLDivElement;
const bubbleClose = document.getElementById('bubble-close') as HTMLButtonElement;
const bubbleJumpBtn = document.getElementById('bubble-jump-btn') as HTMLButtonElement;

const miniDrawer = document.getElementById('mini-task-drawer') as HTMLDivElement;
const miniTaskItems = document.getElementById('mini-task-items') as HTMLDivElement;
const openFullPanelBtn = document.getElementById('open-full-panel-btn') as HTMLButtonElement;
const closeDrawerBtn = document.getElementById('close-drawer-btn') as HTMLButtonElement;

const statusPillBar = document.getElementById('status-pill-bar') as HTMLDivElement;
const pillSummaryBtn = document.getElementById('pill-summary-btn') as HTMLButtonElement;
const pillDot = document.getElementById('pill-dot') as HTMLSpanElement;
const pillText = document.getElementById('pill-text') as HTMLSpanElement;
const pillPanelBtn = document.getElementById('pill-panel-btn') as HTMLButtonElement;

let settings: AppSettings = { ...DEFAULT_SETTINGS };
let activePet: InstalledPetInfo | null = null;
let tasks: TrackedTask[] = [];

// Loaded atlas image & offscreen alpha sampler
let spriteImage: HTMLImageElement | null = null;
let offscreenCanvas: HTMLCanvasElement | null = null;
let offscreenCtx: CanvasRenderingContext2D | null = null;

// Animation & Gaze state
let currentAnim: PetAnimationState = 'idle';
let frameIdx = 0;
let lastFrameTime = performance.now();
let transientAnim: { state: PetAnimationState; until: number } | null = null;
let walkingDir: -1 | 0 | 1 = 0;

// Cursor tracking for V2 16-sector gaze & pixel-alpha hit testing
let lastCursorRel = { x: -999, y: -999 };
let lastCursorMovedAt = 0;
let isHoveringPet = false;

// Bubble state
let activeBubbleTaskId: string | null = null;
let bubbleAutoHideTimer: number | null = null;
let audioCtx: AudioContext | null = null;

function playChime(kind: 'needs_input' | 'completed' | 'failed'): void {
  if (!settings.soundEnabled || settings.soundVolume <= 0.01) return;
  try {
    if (!audioCtx) {
      audioCtx = new AudioContext();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    const now = audioCtx.currentTime;
    const vol = Math.min(1, Math.max(0.05, settings.soundVolume)) * 0.22;

    const notes =
      kind === 'needs_input'
        ? [
            { freq: 659.25, start: 0, dur: 0.13 },
            { freq: 987.77, start: 0.12, dur: 0.13 },
            { freq: 1318.5, start: 0.24, dur: 0.24 },
          ]
        : kind === 'completed'
          ? [
              { freq: 523.25, start: 0, dur: 0.11 },
              { freq: 659.25, start: 0.1, dur: 0.11 },
              { freq: 783.99, start: 0.2, dur: 0.12 },
              { freq: 1046.5, start: 0.31, dur: 0.28 },
            ]
          : [
              { freq: 440, start: 0, dur: 0.16 },
              { freq: 329.63, start: 0.16, dur: 0.26 },
            ];

    for (const n of notes) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = kind === 'failed' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(vol, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {
    // ignore audio hardware errors
  }
}

function loadPetSpritesheet(pet: InstalledPetInfo): void {
  activePet = pet;
  applyScaleAndFlip();

  if (pet.customSingleImage) {
    canvas.classList.add('hidden');
    singleImgEl.classList.remove('hidden');
    singleImgEl.src = pet.spritesheetUrl;
    spriteImage = null;
    offscreenCanvas = null;
    offscreenCtx = null;
    return;
  }

  singleImgEl.classList.add('hidden');
  canvas.classList.remove('hidden');

  const img = new Image();
  img.onload = () => {
    spriteImage = img;
    const oc = document.createElement('canvas');
    oc.width = img.naturalWidth;
    oc.height = img.naturalHeight;
    const octx = oc.getContext('2d', { willReadFrequently: true });
    if (octx) {
      octx.drawImage(img, 0, 0);
      offscreenCanvas = oc;
      offscreenCtx = octx;
    }
    frameIdx = 0;
  };
  img.src = `${pet.spritesheetUrl}?v=${Date.now()}`;
}

function applyScaleAndFlip(): void {
  const scale = settings.petScale || 0.85;
  const w = Math.round(192 * scale);
  const h = Math.round(208 * scale);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  singleImgEl.style.maxWidth = `${w}px`;
  singleImgEl.style.maxHeight = `${h}px`;

  const flipTransform = settings.horizontalFlip ? 'scaleX(-1)' : 'none';
  canvas.style.transform = flipTransform;
  singleImgEl.style.transform = flipTransform;
}

function resolveDesiredAnim(now: number): PetAnimationState {
  if (transientAnim && now < transientAnim.until) {
    return transientAnim.state;
  }
  transientAnim = null;

  const agg = deriveAggregatePetState(tasks);
  if (agg.anim !== 'idle') {
    return agg.anim;
  }

  if (walkingDir === 1) {
    return settings.horizontalFlip ? 'running-left' : 'running-right';
  }
  if (walkingDir === -1) {
    return settings.horizontalFlip ? 'running-right' : 'running-left';
  }

  return 'idle';
}

function getCurrentCell(now: number): { row: number; col: number } {
  const desired = resolveDesiredAnim(now);
  if (desired !== currentAnim) {
    currentAnim = desired;
    frameIdx = 0;
    lastFrameTime = now;
  }

  // V2 16-direction cursor gaze when idle and cursor recently moved
  if (
    currentAnim === 'idle' &&
    activePet?.version === 2 &&
    settings.gazeFollowCursor &&
    now - lastCursorMovedAt < 1500
  ) {
    const rect = canvas.getBoundingClientRect();
    const anchorX = rect.left + rect.width * (activePet.gazeAnchor?.x ?? 0.5);
    const anchorY = rect.top + rect.height * (activePet.gazeAnchor?.y ?? 0.45);
    const gaze = computeV2GazeCell(
      lastCursorRel.x - anchorX,
      lastCursorRel.y - anchorY,
      settings.horizontalFlip,
    );
    if (gaze) {
      return gaze;
    }
  }

  const spec = CODEX_SPRITE_ROWS[currentAnim] || CODEX_SPRITE_ROWS.idle;
  const frameInterval = 1000 / spec.fps;
  if (now - lastFrameTime >= frameInterval) {
    lastFrameTime = now;
    if (frameIdx + 1 < spec.frames) {
      frameIdx++;
    } else if (spec.loop) {
      frameIdx = 0;
    }
  }

  return { row: spec.row, col: frameIdx % spec.frames };
}

let activeDrawnCell = { row: 0, col: 0 };

function renderLoop(now: number): void {
  if (spriteImage && activePet && !activePet.customSingleImage) {
    const totalRows = getAtlasRowCount(activePet.version);
    const cellW = spriteImage.naturalWidth / CODEX_ATLAS_COLS;
    const cellH = spriteImage.naturalHeight / totalRows;

    if (canvas.width !== Math.round(cellW) || canvas.height !== Math.round(cellH)) {
      canvas.width = Math.round(cellW);
      canvas.height = Math.round(cellH);
    }

    const cell = getCurrentCell(now);
    activeDrawnCell = cell;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      spriteImage,
      Math.round(cell.col * cellW),
      Math.round(cell.row * cellH),
      Math.round(cellW),
      Math.round(cellH),
      0,
      0,
      canvas.width,
      canvas.height,
    );
  }

  requestAnimationFrame(renderLoop);
}

/**
 * Pixel-accurate hit testing so transparent empty areas pass clicks straight through
 * to code editors / desktop windows behind Mo Zhu.
 */
function hitTestInteractiveAt(clientX: number, clientY: number): boolean {
  if (clientX < 0 || clientY < 0 || clientX > window.innerWidth || clientY > window.innerHeight) {
    return false;
  }

  // 1. Check visible HUD elements (speech bubble, mini task drawer, status pill bar)
  for (const el of [speechBubble, miniDrawer, statusPillBar]) {
    if (!el.classList.contains('hidden')) {
      const r = el.getBoundingClientRect();
      if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 4 && clientY <= r.bottom + 4) {
        return true;
      }
    }
  }

  // 2. Check single-image fallback bounding box
  if (activePet?.customSingleImage) {
    const r = singleImgEl.getBoundingClientRect();
    return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
  }

  // 3. Check exact sprite pixel alpha > 16
  const rect = canvas.getBoundingClientRect();
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
    return false;
  }

  if (!spriteImage || !offscreenCtx || !activePet) {
    return true; // Fail-open interactive so pet is always grabbable while loading
  }

  let normX = (clientX - rect.left) / Math.max(1, rect.width);
  const normY = (clientY - rect.top) / Math.max(1, rect.height);
  if (settings.horizontalFlip) {
    normX = 1 - normX;
  }

  const totalRows = getAtlasRowCount(activePet.version);
  const cellW = spriteImage.naturalWidth / CODEX_ATLAS_COLS;
  const cellH = spriteImage.naturalHeight / totalRows;

  const px = Math.min(
    spriteImage.naturalWidth - 1,
    Math.max(0, Math.floor((activeDrawnCell.col + normX) * cellW)),
  );
  const py = Math.min(
    spriteImage.naturalHeight - 1,
    Math.max(0, Math.floor((activeDrawnCell.row + normY) * cellH)),
  );

  try {
    const alpha = offscreenCtx.getImageData(px, py, 1, 1).data[3];
    return alpha > 16;
  } catch {
    return true;
  }
}

function updateInteractivity(clientX: number, clientY: number): void {
  const hit = hitTestInteractiveAt(clientX, clientY);
  isHoveringPet = hit;
  api.setPetInteractive(hit);
  renderStatusPillBar();
}

function showBubbleForTask(task: TrackedTask, sticky: boolean): void {
  activeBubbleTaskId = task.id;
  speechBubble.classList.remove(
    'hidden',
    'state-running',
    'state-needs_input',
    'state-completed',
    'state-failed',
  );
  speechBubble.classList.add(`state-${task.status}`);

  bubbleSource.textContent = task.source === 'antigravity' ? 'Antigravity' : 'Codex';
  bubbleSource.className = `source-tag ${task.source}`;

  bubbleStatus.textContent =
    task.status === 'needs_input'
      ? '需要你交互'
      : task.status === 'completed'
        ? '处理完成'
        : task.status === 'failed'
          ? '执行出错'
          : '正在进行';

  bubbleTitle.textContent = task.title || task.workspaceName;
  bubbleDetail.textContent = task.statusDetail || task.workspaceName;

  if (bubbleAutoHideTimer) {
    window.clearTimeout(bubbleAutoHideTimer);
    bubbleAutoHideTimer = null;
  }

  if (!sticky) {
    bubbleAutoHideTimer = window.setTimeout(() => {
      // Keep visible if task transitioned to needs_input meanwhile
      const cur = tasks.find((t) => t.id === activeBubbleTaskId);
      if (cur?.status !== 'needs_input') {
        speechBubble.classList.add('hidden');
      }
    }, 6800);
  }
}

function renderStatusPillBar(): void {
  const waitingCount = tasks.filter((t) => t.status === 'needs_input').length;
  const runningCount = tasks.filter((t) => t.status === 'running').length;
  const unreadDoneCount = tasks.filter(
    (t) => (t.status === 'completed' || t.status === 'failed') && t.unreadCompleted,
  ).length;

  const shouldShow =
    settings.showFloatingHud &&
    (waitingCount > 0 || runningCount > 0 || unreadDoneCount > 0 || isHoveringPet || !miniDrawer.classList.contains('hidden'));

  if (!shouldShow) {
    statusPillBar.classList.add('hidden');
    return;
  }

  statusPillBar.classList.remove('hidden');
  pillDot.className = 'pill-dot';

  if (waitingCount > 0) {
    pillDot.classList.add('needs_input');
    pillText.textContent =
      runningCount > 0
        ? `${waitingCount} 待交互 · ${runningCount} 进行中`
        : `${waitingCount} 个任务需要你交互`;
  } else if (runningCount > 0) {
    pillDot.classList.add('running');
    pillText.textContent = `${runningCount} 个任务正在运行`;
  } else if (unreadDoneCount > 0) {
    pillDot.classList.add('completed');
    pillText.textContent = `${unreadDoneCount} 个任务刚完成`;
  } else {
    const petLabel = activePet?.displayName || '桌宠';
    pillText.textContent = tasks.length > 0 ? `共 ${tasks.length} 条记录` : `${petLabel}待命中`;
  }
}

function renderMiniDrawer(): void {
  miniTaskItems.innerHTML = '';
  if (tasks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mini-task-sub';
    empty.style.padding = '8px 4px';
    empty.style.textAlign = 'center';
    empty.textContent = '暂无活跃任务，在 Codex 或 Antigravity 发起对话即可实时捕获';
    miniTaskItems.appendChild(empty);
    return;
  }

  for (const task of tasks.slice(0, 8)) {
    const row = document.createElement('div');
    row.className = 'mini-task-row';

    const dot = document.createElement('span');
    dot.className = `mini-task-dot ${task.status}`;

    const info = document.createElement('div');
    info.className = 'mini-task-info';

    const title = document.createElement('div');
    title.className = 'mini-task-title';
    const prefix = task.source === 'antigravity' ? '[AGY]' : '[Codex]';
    title.textContent = `${prefix} ${task.title}`;

    const sub = document.createElement('div');
    sub.className = 'mini-task-sub';
    sub.textContent = task.statusDetail;

    info.append(title, sub);

    const jumpTag = document.createElement('span');
    jumpTag.className = 'mini-jump-tag';
    jumpTag.textContent = '跳转 ↗';

    row.append(dot, info, jumpTag);
    row.addEventListener('click', () => {
      api.jumpToTask(task.id);
    });
    miniTaskItems.appendChild(row);
  }
}

function syncTasks(nextTasks: TrackedTask[]): void {
  tasks = nextTasks;
  renderStatusPillBar();
  renderMiniDrawer();

  // Keep speech bubble pinned if there is an active needs_input task
  const urgent = tasks.find((t) => t.status === 'needs_input');
  if (urgent) {
    showBubbleForTask(urgent, true);
  } else if (activeBubbleTaskId) {
    const current = tasks.find((t) => t.id === activeBubbleTaskId);
    if (!current) {
      speechBubble.classList.add('hidden');
    }
  }
}

// Drag & Click interaction on the Pet stage
let pointerDownPos: { x: number; y: number } | null = null;
let didDragMove = false;

spriteStage.addEventListener('mousedown', (e) => {
  if (e.button === 2) {
    e.preventDefault();
    api.togglePanel();
    return;
  }
  if (e.button !== 0) return;

  pointerDownPos = { x: e.screenX, y: e.screenY };
  didDragMove = false;
  api.startPetDrag();
});

window.addEventListener('mousemove', (e) => {
  lastCursorRel = { x: e.clientX, y: e.clientY };
  lastCursorMovedAt = performance.now();

  if (pointerDownPos) {
    if (Math.hypot(e.screenX - pointerDownPos.x, e.screenY - pointerDownPos.y) > 5) {
      didDragMove = true;
    }
  } else {
    updateInteractivity(e.clientX, e.clientY);
  }
});

window.addEventListener('mouseup', (e) => {
  if (!pointerDownPos) return;
  const wasDrag = didDragMove;
  pointerDownPos = null;
  didDragMove = false;
  api.endPetDrag();

  if (!wasDrag && e.button === 0) {
    // Single click on Mo Zhu: if urgent task exists, toggle mini drawer; also wave!
    transientAnim = { state: 'waving', until: performance.now() + 900 };
    frameIdx = 0;
    if (tasks.length > 0) {
      miniDrawer.classList.toggle('hidden');
      renderStatusPillBar();
    }
  }
});

spriteStage.addEventListener('dblclick', () => {
  transientAnim = { state: 'jumping', until: performance.now() + 1000 };
  frameIdx = 0;
  api.togglePanel();
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  api.togglePanel();
});

// HUD button handlers
bubbleClose.addEventListener('click', (e) => {
  e.stopPropagation();
  if (activeBubbleTaskId) {
    api.markTaskRead(activeBubbleTaskId);
  }
  speechBubble.classList.add('hidden');
});

bubbleJumpBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (activeBubbleTaskId) {
    api.jumpToTask(activeBubbleTaskId);
    speechBubble.classList.add('hidden');
  }
});

speechBubble.addEventListener('click', () => {
  if (activeBubbleTaskId) {
    api.jumpToTask(activeBubbleTaskId);
    speechBubble.classList.add('hidden');
  }
});

pillSummaryBtn.addEventListener('click', () => {
  miniDrawer.classList.toggle('hidden');
  renderMiniDrawer();
});

pillPanelBtn.addEventListener('click', () => {
  api.togglePanel();
});

openFullPanelBtn.addEventListener('click', () => {
  miniDrawer.classList.add('hidden');
  api.togglePanel();
});

closeDrawerBtn.addEventListener('click', () => {
  miniDrawer.classList.add('hidden');
  renderStatusPillBar();
});

// IPC subscriptions
api.onSnapshot((snap: AppSnapshot) => {
  const petChanged =
    !activePet ||
    activePet.id !== snap.activePet.id ||
    activePet.spritesheetUrl !== snap.activePet.spritesheetUrl;
  settings = snap.settings;
  if (petChanged) {
    loadPetSpritesheet(snap.activePet);
  } else {
    applyScaleAndFlip();
  }
  syncTasks(snap.tasks);
});

api.onTasksChanged((nextTasks) => {
  syncTasks(nextTasks);
});

api.onTaskAlert((alert) => {
  if (alert.kind === 'needs_input') {
    playChime('needs_input');
    showBubbleForTask(alert.task, true);
  } else if (alert.kind === 'completed') {
    playChime('completed');
    transientAnim = { state: 'jumping', until: performance.now() + 1250 };
    frameIdx = 0;
    showBubbleForTask(alert.task, false);
  } else if (alert.kind === 'failed') {
    playChime('failed');
    showBubbleForTask(alert.task, false);
  } else if (alert.kind === 'started') {
    showBubbleForTask(alert.task, false);
  }
});

api.onCursorPoint((pt) => {
  walkingDir = pt.walkingDir;
  if (Math.hypot(pt.relX - lastCursorRel.x, pt.relY - lastCursorRel.y) > 3) {
    lastCursorRel = { x: pt.relX, y: pt.relY };
    lastCursorMovedAt = performance.now();
  }
  if (!pointerDownPos) {
    updateInteractivity(pt.relX, pt.relY);
  }
});

// Bootstrap
api.getSnapshot().then((snap) => {
  settings = snap.settings;
  loadPetSpritesheet(snap.activePet);
  syncTasks(snap.tasks);
  requestAnimationFrame(renderLoop);
});
