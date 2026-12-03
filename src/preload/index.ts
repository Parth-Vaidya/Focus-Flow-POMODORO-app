import { contextBridge, ipcRenderer } from 'electron';
import { IPC, AppSettings, WidgetPosition, WidgetSyncPayload, SessionRecord, ThemeDefinition, AudioTrack, TaskItem } from '../shared/types';

// Type for the timer state update listener
type TimerStateListener = (stateJson: string) => void;
type NavigateListener = (route: string) => void;

const timerListeners = new Map<TimerStateListener, (event: Electron.IpcRendererEvent, data: string) => void>();
const navigateListeners = new Map<NavigateListener, (event: Electron.IpcRendererEvent, route: string) => void>();

// Narrow, typed API exposed to the renderer
const focusFlowAPI = {
  // Timer controls
  timer: {
    start: (taskName: string) => ipcRenderer.invoke(IPC.TIMER_START, taskName),
    pause: () => ipcRenderer.invoke(IPC.TIMER_PAUSE),
    resume: () => ipcRenderer.invoke(IPC.TIMER_RESUME),
    skip: () => ipcRenderer.invoke(IPC.TIMER_SKIP),
    restart: () => ipcRenderer.invoke(IPC.TIMER_RESTART),
    stop: () => ipcRenderer.invoke(IPC.TIMER_STOP),
    getState: () => ipcRenderer.invoke(IPC.TIMER_STATE_GET),
    onStateUpdate: (cb: TimerStateListener) => {
      const listener = (_event: Electron.IpcRendererEvent, data: string) => cb(data);
      timerListeners.set(cb, listener);
      ipcRenderer.on(IPC.TIMER_STATE_UPDATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.TIMER_STATE_UPDATE, listener);
        timerListeners.delete(cb);
      };
    },
    offStateUpdate: (cb: TimerStateListener) => {
      const listener = timerListeners.get(cb);
      if (listener) {
        ipcRenderer.removeListener(IPC.TIMER_STATE_UPDATE, listener);
        timerListeners.delete(cb);
      }
    },
  },

  // Settings
  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_GET),
    set: (updates: Partial<AppSettings>) => ipcRenderer.invoke(IPC.SETTINGS_SET, updates),
    reset: () => ipcRenderer.invoke(IPC.SETTINGS_RESET),
    onUpdate: (cb: (settings: AppSettings) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: AppSettings) => cb(data);
      ipcRenderer.on(IPC.SETTINGS_UPDATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.SETTINGS_UPDATE, listener);
      };
    },
  },

  // Session history
  history: {
    get: (options?: { limit?: number; offset?: number; taskName?: string }): Promise<SessionRecord[]> =>
      ipcRenderer.invoke(IPC.HISTORY_GET, options),
    delete: (id: string) => ipcRenderer.invoke(IPC.HISTORY_DELETE, id),
    clear: () => ipcRenderer.invoke(IPC.HISTORY_CLEAR),
    exportCsv: () => ipcRenderer.invoke(IPC.HISTORY_EXPORT_CSV),
  },

  // Tasks
  tasks: {
    list: (): Promise<TaskItem[]> => ipcRenderer.invoke(IPC.TASKS_LIST),
    create: (name: string): Promise<{ ok: boolean; task?: TaskItem; matchedExisting?: string; error?: string }> =>
      ipcRenderer.invoke(IPC.TASKS_CREATE, name),
  },

  // Analytics
  analytics: {
    get: (days?: number) => ipcRenderer.invoke(IPC.ANALYTICS_GET, days),
    getDaily: () => ipcRenderer.invoke(IPC.ANALYTICS_DAILY),
    getStreaks: () => ipcRenderer.invoke(IPC.ANALYTICS_STREAKS),
  },

  // Widget
  widget: {
    show: () => ipcRenderer.invoke(IPC.WIDGET_SHOW),
    hide: () => ipcRenderer.invoke(IPC.WIDGET_HIDE),
    setCompact: (compact: boolean): Promise<{ ok: boolean; isCompact: boolean; isHovered: boolean }> =>
      ipcRenderer.invoke(IPC.WIDGET_SET_COMPACT, compact),
    getCompact: (): Promise<boolean> => ipcRenderer.invoke(IPC.WIDGET_GET_COMPACT),
    onSyncState: (cb: (payload: WidgetSyncPayload) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: WidgetSyncPayload) => cb(payload);
      ipcRenderer.on(IPC.WIDGET_SYNC_STATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.WIDGET_SYNC_STATE, listener);
      };
    },
    setPosition: (pos: WidgetPosition) => ipcRenderer.invoke(IPC.WIDGET_SET_POSITION, pos),
    getPosition: () => ipcRenderer.invoke(IPC.WIDGET_GET_POSITION),
    dragStart: (screenX: number, screenY: number) => ipcRenderer.send(IPC.WIDGET_DRAG_START, { screenX, screenY }),
    dragMove: (screenX: number, screenY: number) => ipcRenderer.send(IPC.WIDGET_DRAG_MOVE, { screenX, screenY }),
    dragEnd: () => ipcRenderer.send(IPC.WIDGET_DRAG_END),
    focusMain: (route?: string) => ipcRenderer.invoke(IPC.MAIN_FOCUS, route),
  },

  // Audio
  audio: {
    getLibrary: (): Promise<AudioTrack[]> => ipcRenderer.invoke(IPC.AUDIO_GET_LIBRARY),
    openFolder: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.AUDIO_OPEN_FOLDER),
    refreshLibrary: (): Promise<AudioTrack[]> => ipcRenderer.invoke(IPC.AUDIO_REFRESH_LIBRARY),
    getBreakLibrary: (): Promise<AudioTrack[]> => ipcRenderer.invoke(IPC.AUDIO_GET_BREAK_LIBRARY),
    openBreakFolder: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.AUDIO_OPEN_BREAK_FOLDER),
    refreshBreakLibrary: (): Promise<AudioTrack[]> => ipcRenderer.invoke(IPC.AUDIO_REFRESH_BREAK_LIBRARY),
    getSoftWhiteNoiseStatus: (): Promise<{ available: boolean; path?: string; fileName?: string }> =>
      ipcRenderer.invoke(IPC.AUDIO_SOFT_WHITE_NOISE_STATUS),
    playAlert: () => ipcRenderer.invoke(IPC.AUDIO_ALERT),
    onAlert: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on(IPC.AUDIO_ALERT, listener);
      return () => {
        ipcRenderer.removeListener(IPC.AUDIO_ALERT, listener);
      };
    },
  },

  // Themes
  themes: {
    getAll: (): Promise<{ builtIn: ThemeDefinition[]; custom: ThemeDefinition[] }> =>
      ipcRenderer.invoke(IPC.THEMES_GET_ALL),
    openFolder: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.THEMES_OPEN_FOLDER),
    refresh: (): Promise<{ builtIn: ThemeDefinition[]; custom: ThemeDefinition[] }> =>
      ipcRenderer.invoke(IPC.THEMES_REFRESH),
    onUpdate: (cb: (themes: { builtIn: ThemeDefinition[]; custom: ThemeDefinition[] }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { builtIn: ThemeDefinition[]; custom: ThemeDefinition[] }) => cb(data);
      ipcRenderer.on(IPC.THEMES_UPDATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.THEMES_UPDATE, listener);
      };
    },
  },

  // Recovery
  recovery: {
    get: () => ipcRenderer.invoke(IPC.RECOVERY_GET),
    resume: () => ipcRenderer.invoke(IPC.RECOVERY_RESUME),
    dismiss: () => ipcRenderer.invoke(IPC.RECOVERY_DISMISS),
  },

  // Navigation (from main to renderer)
  onNavigate: (cb: NavigateListener) => {
    const listener = (_event: Electron.IpcRendererEvent, route: string) => cb(route);
    navigateListeners.set(cb, listener);
    ipcRenderer.on(IPC.NAVIGATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.NAVIGATE, listener);
      navigateListeners.delete(cb);
    };
  },
  offNavigate: (cb: NavigateListener) => {
    const listener = navigateListeners.get(cb);
    if (listener) {
      ipcRenderer.removeListener(IPC.NAVIGATE, listener);
      navigateListeners.delete(cb);
    }
  },

  // App info
  getVersion: (): Promise<string> => ipcRenderer.invoke(IPC.APP_VERSION),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, url),

  // Platform info
  platform: process.platform,
};

contextBridge.exposeInMainWorld('focusFlow', focusFlowAPI);

export type FocusFlowAPI = typeof focusFlowAPI;
