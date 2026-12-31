import type { MoZhuBridgeAPI } from '../main/preload';
import {
  CODEX_ATLAS_COLS,
  CODEX_SPRITE_ROWS,
  getAtlasRowCount,
} from '../shared/pet-spec';
import {
  AppSnapshot,
  HookStatusInfo,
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

let snapshot: AppSnapshot | null = null;
let currentFilter: 'all' | 'needs_input' | 'antigravity' | 'codex' = 'all';

// Wardrobe preview state
let previewImg: HTMLImageElement | null = null;
let previewAnim: PetAnimationState = 'idle';
let previewFrame = 0;
let lastPreviewTick = performance.now();

const toastBanner = document.getElementById('toast-banner') as HTMLDivElement;
let toastTimer: number | null = null;

function showToast(msg: string): void {
  toastBanner.textContent = msg;
  toastBanner.classList.remove('hidden');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastBanner.classList.add('hidden');
  }, 3400);
}

function formatRelativeTime(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 10) return '刚刚';
  if (sec < 60) return `${sec}秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟前`;
  const hr = Math.floor(min / 60);
  return `${hr}小时前`;
}

// Tab navigation
document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab!;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${target}`)?.classList.add('active');
  });
});

// Titlebar buttons
document.getElementById('close-panel-btn')?.addEventListener('click', () => {
  api.closePanel();
});

document.getElementById('demo-btn')?.addEventListener('click', async () => {
  await api.runDemoSimulation();
  showToast('已启动演示：观察桌面上宠物的进行中 → 待交互 → 完成跳跃变化！');
});

// Filter buttons
document.querySelectorAll<HTMLButtonElement>('.filter-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    currentFilter = (pill.dataset.filter as any) || 'all';
    document.querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    if (snapshot) renderTasks(snapshot.tasks);
  });
});

document.getElementById('clear-finished-btn')?.addEventListener('click', () => {
  api.clearFinishedTasks();
});

function renderTasks(tasks: TrackedTask[]): void {
  const waitingCount = tasks.filter((t) => t.status === 'needs_input').length;
  const runningCount = tasks.filter((t) => t.status === 'running').length;
  const doneCount = tasks.filter(
    (t) => t.status === 'completed' || t.status === 'failed',
  ).length;

  (document.getElementById('stat-waiting') as HTMLElement).textContent = String(waitingCount);
  (document.getElementById('stat-running') as HTMLElement).textContent = String(runningCount);
  (document.getElementById('stat-done') as HTMLElement).textContent = String(doneCount);

  const navBadge = document.getElementById('nav-badge') as HTMLElement;
  if (waitingCount > 0) {
    navBadge.textContent = String(waitingCount);
    navBadge.classList.remove('hidden');
  } else {
    navBadge.classList.add('hidden');
  }

  const filtered = tasks.filter((t) => {
    if (currentFilter === 'needs_input') return t.status === 'needs_input';
    if (currentFilter === 'antigravity') return t.source === 'antigravity';
    if (currentFilter === 'codex') return t.source === 'codex';
    return true;
  });

  const listEl = document.getElementById('task-list') as HTMLDivElement;
  listEl.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML =
      currentFilter === 'all'
        ? '当前暂无捕获到的任务。<br/>当你在 <strong>Codex 桌面端</strong> 或 <strong>Antigravity 桌面端</strong> 发起对话时，任务会实时出现在这里；你也可以点击右上角 <strong>“▶ 模拟提醒”</strong> 立即预览效果。'
        : '当前筛选条件下暂无任务记录。';
    listEl.appendChild(empty);
    return;
  }

  for (const task of filtered) {
    const card = document.createElement('div');
    card.className = `task-card status-${task.status}`;

    const head = document.createElement('div');
    head.className = 'task-card-head';

    const srcBadge = document.createElement('span');
    srcBadge.className = `badge-source ${task.source}`;
    srcBadge.textContent = task.source === 'antigravity' ? 'Antigravity' : 'Codex';

    const stateBadge = document.createElement('span');
    stateBadge.className = `badge-state ${task.status}`;
    stateBadge.textContent =
      task.status === 'needs_input'
        ? '需要你交互'
        : task.status === 'running'
          ? '正在进行'
          : task.status === 'failed'
            ? '执行出错'
            : '处理结束';

    const timeEl = document.createElement('span');
    timeEl.className = 'task-time';
    timeEl.textContent = formatRelativeTime(task.updatedAt);

    head.append(srcBadge, stateBadge, timeEl);

    const titleEl = document.createElement('div');
    titleEl.className = 'task-title';
    titleEl.textContent = task.title || task.workspaceName;

    const metaEl = document.createElement('div');
    metaEl.className = 'task-meta';
    const detailLine = document.createElement('div');
    detailLine.textContent = `状态详情：${task.statusDetail}`;
    metaEl.appendChild(detailLine);

    if (task.workspacePath) {
      const wsLine = document.createElement('div');
      wsLine.textContent = `工作区：${task.workspacePath}`;
      metaEl.appendChild(wsLine);
    }

    const actions = document.createElement('div');
    actions.className = 'task-actions';

    if (task.workspacePath) {
      const openDirBtn = document.createElement('button');
      openDirBtn.className = 'subtle-btn';
      openDirBtn.textContent = '打开目录';
      openDirBtn.addEventListener('click', () => {
        api.openExternalPath(task.workspacePath);
      });
      actions.appendChild(openDirBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'subtle-btn';
    dismissBtn.textContent = '移除';
    dismissBtn.addEventListener('click', () => {
      api.dismissTask(task.id);
    });

    const jumpBtn = document.createElement('button');
    jumpBtn.className = 'primary-sm-btn';
    jumpBtn.textContent =
      task.status === 'needs_input' ? '立即前往处理 ↗' : '跳转到该对话 ↗';
    jumpBtn.addEventListener('click', async () => {
      const res = await api.jumpToTask(task.id);
      if (!res.ok) {
        showToast(
          `未能自动定位到 ${task.source === 'antigravity' ? 'Antigravity' : 'Codex'} 窗口 (${res.reason || '请确认客户端已打开'})`,
        );
      } else {
        showToast(
          res.searched
            ? `已唤起 ${res.matchedTitle || '目标窗口'} 并自动填入对话搜索`
            : `已将 ${res.matchedTitle || '目标窗口'} 切到最前台`,
        );
      }
    });

    actions.append(dismissBtn, jumpBtn);
    card.append(head, titleEl, metaEl, actions);
    listEl.appendChild(card);
  }
}

// Wardrobe / Pets tab
function renderPetsTab(pets: InstalledPetInfo[], activePet: InstalledPetInfo): void {
  (document.getElementById('preview-pet-name') as HTMLElement).textContent = activePet.displayName;
  (document.getElementById('preview-pet-badge') as HTMLElement).textContent = activePet.customSingleImage
    ? '自定义图片'
    : activePet.version === 2
      ? 'Codex V2 · 16向眼神'
      : 'Codex V1 · 9状态图集';
  (document.getElementById('preview-pet-desc') as HTMLElement).textContent =
    activePet.description || '支持完整任务状态动画反馈';

  const pCanvas = document.getElementById('preview-canvas') as HTMLCanvasElement;
  const pSingle = document.getElementById('preview-single-img') as HTMLImageElement;

  if (activePet.customSingleImage) {
    pCanvas.classList.add('hidden');
    pSingle.classList.remove('hidden');
    pSingle.src = activePet.spritesheetUrl;
    previewImg = null;
  } else {
    pSingle.classList.add('hidden');
    pCanvas.classList.remove('hidden');
    const img = new Image();
    img.onload = () => {
      previewImg = img;
      previewFrame = 0;
    };
    img.src = activePet.spritesheetUrl;
  }

  const grid = document.getElementById('pet-grid') as HTMLDivElement;
  grid.innerHTML = '';

  for (const pet of pets) {
    const card = document.createElement('div');
    card.className = `pet-item-card ${pet.id === activePet.id ? 'active' : ''}`;

    const top = document.createElement('div');
    top.className = 'pet-item-top';

    const name = document.createElement('span');
    name.className = 'pet-item-name';
    name.textContent = pet.displayName;

    const kind = document.createElement('span');
    kind.className = 'pet-item-kind';
    kind.textContent =
      pet.sourceKind === 'builtin'
        ? '内置默认'
        : pet.sourceKind === 'codex-local'
          ? '本地 Codex'
          : '自定义导入';

    top.append(name, kind);

    const desc = document.createElement('div');
    desc.className = 'setting-desc';
    desc.textContent = pet.customSingleImage
      ? '自定义图片形象'
      : `V${pet.version} 图集 (${pet.version === 2 ? '8×11' : '8×9'})`;

    const actions = document.createElement('div');
    actions.className = 'pet-item-actions';

    if (pet.sourceKind === 'imported') {
      const delBtn = document.createElement('button');
      delBtn.className = 'subtle-btn';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => {
        api.removePet(pet.id);
      });
      actions.appendChild(delBtn);
    }

    const useBtn = document.createElement('button');
    useBtn.className = pet.id === activePet.id ? 'subtle-btn' : 'primary-sm-btn';
    useBtn.textContent = pet.id === activePet.id ? '当前使用中' : '切换使用';
    useBtn.disabled = pet.id === activePet.id;
    useBtn.addEventListener('click', () => {
      api.selectPet(pet.id);
    });
    actions.appendChild(useBtn);

    card.append(top, desc, actions);
    grid.appendChild(card);
  }
}

document.querySelectorAll<HTMLButtonElement>('.anim-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    previewAnim = (chip.dataset.anim as PetAnimationState) || 'idle';
    previewFrame = 0;
    document.querySelectorAll('.anim-chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
  });
});

document.getElementById('import-file-btn')?.addEventListener('click', async () => {
  const res = await api.importPetDialog('file');
  if (res.ok) {
    showToast('新桌宠形象导入成功并已切换！');
  } else if (res.error) {
    showToast(`导入失败：${res.error}`);
  }
});

document.getElementById('import-folder-btn')?.addEventListener('click', async () => {
  const res = await api.importPetDialog('folder');
  if (res.ok) {
    showToast('宠物文件夹导入成功并已切换！');
  } else if (res.error) {
    showToast(`导入失败：${res.error}`);
  }
});

function previewRenderLoop(now: number): void {
  const pCanvas = document.getElementById('preview-canvas') as HTMLCanvasElement;
  if (previewImg && snapshot && !snapshot.activePet.customSingleImage) {
    const pCtx = pCanvas.getContext('2d')!;
    const rows = getAtlasRowCount(snapshot.activePet.version);
    const cw = previewImg.naturalWidth / CODEX_ATLAS_COLS;
    const ch = previewImg.naturalHeight / rows;

    if (pCanvas.width !== Math.round(cw) || pCanvas.height !== Math.round(ch)) {
      pCanvas.width = Math.round(cw);
      pCanvas.height = Math.round(ch);
    }

    const spec = CODEX_SPRITE_ROWS[previewAnim] || CODEX_SPRITE_ROWS.idle;
    if (now - lastPreviewTick >= 1000 / spec.fps) {
      lastPreviewTick = now;
      previewFrame = (previewFrame + 1) % spec.frames;
    }

    pCtx.clearRect(0, 0, pCanvas.width, pCanvas.height);
    pCtx.imageSmoothingEnabled = false;
    pCtx.drawImage(
      previewImg,
      Math.round(previewFrame * cw),
      Math.round(spec.row * ch),
      Math.round(cw),
      Math.round(ch),
      0,
      0,
      pCanvas.width,
      pCanvas.height,
    );
  }
  requestAnimationFrame(previewRenderLoop);
}

// Hooks tab
function renderHooksTab(hs: HookStatusInfo): void {
  (document.getElementById('ag-hook-path') as HTMLElement).textContent = hs.antigravityConfigPath;
  (document.getElementById('cx-hook-path') as HTMLElement).textContent = hs.codexConfigPath;

  const agBadge = document.getElementById('ag-hook-badge') as HTMLElement;
  agBadge.textContent = hs.antigravityInstalled ? '✓ 已接入监听' : '未配置';
  agBadge.className = `hook-status-badge ${hs.antigravityInstalled ? 'ok' : 'off'}`;

  const cxBadge = document.getElementById('cx-hook-badge') as HTMLElement;
  cxBadge.textContent = hs.codexInstalled ? '✓ 已接入监听' : '未配置';
  cxBadge.className = `hook-status-badge ${hs.codexInstalled ? 'ok' : 'off'}`;

  (document.getElementById('server-meta-line') as HTMLElement).textContent =
    `本地事件接收服务: 127.0.0.1:${hs.serverPort} · 转发器: ${hs.hookBinaryPath}`;
}

document.getElementById('reinstall-hooks-btn')?.addEventListener('click', async () => {
  const hs = await api.installHooks();
  renderHooksTab(hs);
  showToast('已成功写入 Antigravity 与 Codex 全局监听配置！');
});

document.getElementById('uninstall-hooks-btn')?.addEventListener('click', async () => {
  const hs = await api.uninstallHooks();
  renderHooksTab(hs);
  showToast('已从 Antigravity 与 Codex 中移除 AgentPet 的 Hook 配置。');
});

document.getElementById('open-ag-dir-btn')?.addEventListener('click', () => {
  if (snapshot) api.openExternalPath(snapshot.hookStatus.antigravityConfigPath);
});

document.getElementById('open-cx-dir-btn')?.addEventListener('click', () => {
  if (snapshot) api.openExternalPath(snapshot.hookStatus.codexConfigPath);
});

// Settings tab
const elJumpMode = document.getElementById('set-jump-mode') as HTMLSelectElement;
const elPetScale = document.getElementById('set-pet-scale') as HTMLSelectElement;
const elAlwaysTop = document.getElementById('set-always-on-top') as HTMLInputElement;
const elAutoWalk = document.getElementById('set-auto-walk') as HTMLInputElement;
const elGaze = document.getElementById('set-gaze') as HTMLInputElement;
const elFloatingHud = document.getElementById('set-floating-hud') as HTMLInputElement;
const elFlip = document.getElementById('set-flip') as HTMLInputElement;
const elSound = document.getElementById('set-sound') as HTMLInputElement;
const elVolume = document.getElementById('set-volume') as HTMLInputElement;
const elAutoHooks = document.getElementById('set-auto-hooks') as HTMLInputElement;

function renderSettingsTab(snap: AppSnapshot): void {
  const s = snap.settings;
  elJumpMode.value = s.jumpMode;
  elPetScale.value = String(s.petScale);
  elAlwaysTop.checked = s.alwaysOnTop;
  elAutoWalk.checked = s.autoWalk;
  elGaze.checked = s.gazeFollowCursor;
  elFloatingHud.checked = s.showFloatingHud;
  elFlip.checked = s.horizontalFlip;
  elSound.checked = s.soundEnabled;
  elVolume.value = String(s.soundVolume);
  elAutoHooks.checked = s.autoInstallHooksOnStart;
}

elJumpMode.addEventListener('change', () => {
  api.updateSettings({ jumpMode: elJumpMode.value as any });
});
elPetScale.addEventListener('change', () => {
  api.updateSettings({ petScale: Number(elPetScale.value) });
});
elAlwaysTop.addEventListener('change', () => {
  api.updateSettings({ alwaysOnTop: elAlwaysTop.checked });
});
elAutoWalk.addEventListener('change', () => {
  api.updateSettings({ autoWalk: elAutoWalk.checked });
});
elGaze.addEventListener('change', () => {
  api.updateSettings({ gazeFollowCursor: elGaze.checked });
});
elFloatingHud.addEventListener('change', () => {
  api.updateSettings({ showFloatingHud: elFloatingHud.checked });
});
elFlip.addEventListener('change', () => {
  api.updateSettings({ horizontalFlip: elFlip.checked });
});
elSound.addEventListener('change', () => {
  api.updateSettings({ soundEnabled: elSound.checked });
});
elVolume.addEventListener('input', () => {
  api.updateSettings({ soundVolume: Number(elVolume.value) });
});
elAutoHooks.addEventListener('change', () => {
  api.updateSettings({ autoInstallHooksOnStart: elAutoHooks.checked });
});

document.getElementById('summon-pet-btn')?.addEventListener('click', () => {
  api.summonPetCenter();
  showToast('已将桌宠召唤回主屏幕下方！');
});

function applyFullSnapshot(snap: AppSnapshot): void {
  const petChanged =
    !snapshot ||
    snapshot.activePet.id !== snap.activePet.id ||
    snapshot.activePet.spritesheetUrl !== snap.activePet.spritesheetUrl;
  snapshot = snap;
  renderTasks(snap.tasks);
  if (petChanged || !previewImg) {
    renderPetsTab(snap.pets, snap.activePet);
  } else {
    // Still refresh active button states in grid
    renderPetsTab(snap.pets, snap.activePet);
  }
  renderHooksTab(snap.hookStatus);
  renderSettingsTab(snap);
}

api.onSnapshot((snap) => applyFullSnapshot(snap));
api.onTasksChanged((nextTasks) => {
  if (snapshot) {
    snapshot.tasks = nextTasks;
    renderTasks(nextTasks);
  }
});

// Refresh relative timestamps every 15s
setInterval(() => {
  if (snapshot) renderTasks(snapshot.tasks);
}, 15000);

api.getSnapshot().then((snap) => {
  applyFullSnapshot(snap);
  requestAnimationFrame(previewRenderLoop);
});
