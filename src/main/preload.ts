import { contextBridge, ipcRenderer } from 'electron';
import { AppSettings, AppSnapshot, HookStatusInfo, TrackedTask } from '../shared/types';
import { TaskAlertEvent } from './task-tracker';

export interface MoZhuBridgeAPI {
  getSnapshot(): Promise<AppSnapshot>;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSnapshot>;
  selectPet(petId: string): Promise<AppSnapshot>;
  importPetDialog(kind: 'file' | 'folder'): Promise<{ ok: boolean; error?: string; snapshot?: AppSnapshot }>;
  removePet(petId: string): Promise<AppSnapshot>;
  installHooks(): Promise<HookStatusInfo>;
  uninstallHooks(): Promise<HookStatusInfo>;
  jumpToTask(taskId: string): Promise<{ ok: boolean; reason?: string; matchedTitle?: string; searched?: boolean }>;
  dismissTask(taskId: string): Promise<void>;
  markTaskRead(taskId: string): Promise<void>;
  clearFinishedTasks(): Promise<void>;
  runDemoSimulation(): Promise<void>;
  togglePanel(): void;
  closePanel(): void;
  openExternalPath(targetPath: string): Promise<void>;

  // Pet window specific interactions
  setPetInteractive(interactive: boolean): void;
  startPetDrag(): void;
  endPetDrag(): void;
  summonPetCenter(): void;

  // Subscriptions
  onSnapshot(cb: (snapshot: AppSnapshot) => void): () => void;
  onTasksChanged(cb: (tasks: TrackedTask[]) => void): () => void;
  onTaskAlert(cb: (alert: TaskAlertEvent) => void): () => void;
  onCursorPoint(
    cb: (pt: { relX: number; relY: number; insideWindow: boolean; walkingDir: -1 | 0 | 1 }) => void,
  ): () => void;
}

const api: MoZhuBridgeAPI = {
  getSnapshot: () => ipcRenderer.invoke('app:get-snapshot'),
  updateSettings: (patch) => ipcRenderer.invoke('app:update-settings', patch),
  selectPet: (petId) => ipcRenderer.invoke('pets:select', petId),
  importPetDialog: (kind) => ipcRenderer.invoke('pets:import-dialog', kind),
  removePet: (petId) => ipcRenderer.invoke('pets:remove', petId),
  installHooks: () => ipcRenderer.invoke('hooks:install'),
  uninstallHooks: () => ipcRenderer.invoke('hooks:uninstall'),
  jumpToTask: (taskId) => ipcRenderer.invoke('tasks:jump', taskId),
  dismissTask: (taskId) => ipcRenderer.invoke('tasks:dismiss', taskId),
  markTaskRead: (taskId) => ipcRenderer.invoke('tasks:mark-read', taskId),
  clearFinishedTasks: () => ipcRenderer.invoke('tasks:clear-finished'),
  runDemoSimulation: () => ipcRenderer.invoke('tasks:simulate-demo'),
  togglePanel: () => ipcRenderer.send('panel:toggle'),
  closePanel: () => ipcRenderer.send('panel:close'),
  openExternalPath: (targetPath) => ipcRenderer.invoke('app:open-path', targetPath),

  setPetInteractive: (interactive) => ipcRenderer.send('pet:set-interactive', interactive),
  startPetDrag: () => ipcRenderer.send('pet:drag-start'),
  endPetDrag: () => ipcRenderer.send('pet:drag-end'),
  summonPetCenter: () => ipcRenderer.send('pet:summon-center'),

  onSnapshot: (cb) => {
    const handler = (_e: unknown, snap: AppSnapshot) => cb(snap);
    ipcRenderer.on('app:snapshot', handler);
    return () => ipcRenderer.removeListener('app:snapshot', handler);
  },
  onTasksChanged: (cb) => {
    const handler = (_e: unknown, tasks: TrackedTask[]) => cb(tasks);
    ipcRenderer.on('tasks:changed', handler);
    return () => ipcRenderer.removeListener('tasks:changed', handler);
  },
  onTaskAlert: (cb) => {
    const handler = (_e: unknown, alert: TaskAlertEvent) => cb(alert);
    ipcRenderer.on('tasks:alert', handler);
    return () => ipcRenderer.removeListener('tasks:alert', handler);
  },
  onCursorPoint: (cb) => {
    const handler = (
      _e: unknown,
      pt: { relX: number; relY: number; insideWindow: boolean; walkingDir: -1 | 0 | 1 },
    ) => cb(pt);
    ipcRenderer.on('pet:cursor-point', handler);
    return () => ipcRenderer.removeListener('pet:cursor-point', handler);
  },
};

contextBridge.exposeInMainWorld('mozhuAPI', api);
