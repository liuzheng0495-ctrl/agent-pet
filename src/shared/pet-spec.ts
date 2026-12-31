import { PetAnimationState, TrackedTask } from './types';

export interface SpriteRowSpec {
  row: number;
  frames: number;
  fps: number;
  loop: boolean;
}

/**
 * Official Codex Pet V1 (8x9) & V2 (8x11) row specification:
 * Grid has 8 columns per row.
 * V1 total rows = 9 (standard 1536x1872, 192x208 per cell)
 * V2 total rows = 11 (standard 1536x2288, rows 9..10 hold 16 clockwise gaze cells, plus row 0 col 6 neutral pose)
 */
export const CODEX_SPRITE_ROWS: Record<PetAnimationState, SpriteRowSpec> = {
  idle: { row: 0, frames: 6, fps: 6, loop: true },
  'running-right': { row: 1, frames: 8, fps: 10, loop: true },
  'running-left': { row: 2, frames: 8, fps: 10, loop: true },
  waving: { row: 3, frames: 4, fps: 7, loop: false },
  jumping: { row: 4, frames: 5, fps: 8, loop: false },
  failed: { row: 5, frames: 8, fps: 8, loop: true },
  waiting: { row: 6, frames: 6, fps: 7, loop: true },
  running: { row: 7, frames: 6, fps: 8, loop: true },
  review: { row: 8, frames: 6, fps: 7, loop: true },
};

export const CODEX_ATLAS_COLS = 8;

export function getAtlasRowCount(version: 1 | 2): number {
  return version === 2 ? 11 : 9;
}

/**
 * Maps sixteen clockwise look-direction sectors (0 = North/Up, 4 = East/Right, 8 = South/Down, 12 = West/Left)
 * to rows 9 and 10 (8 cells each) in a Codex V2 spritesheet.
 *
 * Math check: atan2(dx, -dy) yields angle in (-PI, PI] where 0 = Up, +PI/2 = Right, PI = Down, -PI/2 = Left.
 */
export function computeV2GazeCell(
  dx: number,
  dy: number,
  flippedHorizontally: boolean,
): { row: number; col: number } | null {
  const dist = Math.hypot(dx, dy);
  if (dist < 28) {
    // Dead zone right over the pet's face: stay in normal breathing idle
    return null;
  }
  const effectiveDx = flippedHorizontally ? -dx : dx;
  let angle = Math.atan2(effectiveDx, -dy); // 0 = North, clockwise positive
  if (angle < 0) {
    angle += Math.PI * 2;
  }
  const sectorSize = (Math.PI * 2) / 16; // 22.5 deg
  const sector = Math.floor((angle + sectorSize / 2) / sectorSize) % 16;
  return {
    row: 9 + Math.floor(sector / 8),
    col: sector % 8,
  };
}

/**
 * Determines which primary animation state the desktop pet should display
 * based on all currently tracked tasks across Codex & Antigravity.
 */
export function deriveAggregatePetState(tasks: TrackedTask[]): {
  anim: PetAnimationState;
  headline: string;
  urgentTask?: TrackedTask;
} {
  const needsInput = tasks
    .filter((t) => t.status === 'needs_input')
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (needsInput.length > 0) {
    const top = needsInput[0];
    const badge = top.source === 'antigravity' ? 'Antigravity' : 'Codex';
    const isReview =
      top.statusDetail.includes('审') ||
      top.statusDetail.includes('确认') ||
      top.statusDetail.includes('批准') ||
      top.statusDetail.includes('授权');
    return {
      anim: isReview ? 'review' : 'waiting',
      headline: `[${badge}] 需要你交互：${top.title}`,
      urgentTask: top,
    };
  }

  const running = tasks
    .filter((t) => t.status === 'running')
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (running.length > 0) {
    const top = running[0];
    const badge = top.source === 'antigravity' ? 'Antigravity' : 'Codex';
    const extra = running.length > 1 ? ` (+${running.length - 1}个并行)` : '';
    return {
      anim: 'running',
      headline: `[${badge}] 进行中${extra}：${top.title}`,
      urgentTask: top,
    };
  }

  const unreadFailed = tasks
    .filter((t) => t.status === 'failed' && t.unreadCompleted)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (unreadFailed.length > 0) {
    const top = unreadFailed[0];
    const badge = top.source === 'antigravity' ? 'Antigravity' : 'Codex';
    return {
      anim: 'failed',
      headline: `[${badge}] 任务出错：${top.title}`,
      urgentTask: top,
    };
  }

  const unreadDone = tasks
    .filter((t) => t.status === 'completed' && t.unreadCompleted)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (unreadDone.length > 0) {
    const top = unreadDone[0];
    const badge = top.source === 'antigravity' ? 'Antigravity' : 'Codex';
    return {
      anim: 'waving',
      headline: `[${badge}] 已完成：${top.title}`,
      urgentTask: top,
    };
  }

  return {
    anim: 'idle',
    headline: '桌宠待命中 · 正在监听 Codex 与 Antigravity',
  };
}
