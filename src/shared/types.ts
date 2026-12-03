// Shared types used across main, preload, and renderer

export type SessionType = 'focus' | 'short-break' | 'long-break';

export type SessionStatus = 'idle' | 'running' | 'paused' | 'completed' | 'skipped' | 'stopped' | 'interrupted';

export type TimerStyle = 'digital' | 'circular';

export type BuiltInTheme = 'midnight' | 'dark-burgundy' | 'muted-plum' | 'warm-sand';
export type Theme = BuiltInTheme | string;

export interface ThemeColors {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  border: string;
  input: string;
  ring: string;
  timerFocus: string;
  timerShortBreak: string;
  timerLongBreak: string;
}

export interface ThemeDefinition {
  id: string;
  name: string;
  version?: string;
  author?: string;
  isCustom: boolean;
  colors: ThemeColors;
}

export type AudioPlaybackMode = 'single' | 'sequential' | 'shuffle';
export type BackgroundAudioSource = 'tracks' | 'white-noise' | 'soft-white-noise';

export interface AudioTrack {
  id: string;
  name: string;
  fileName: string;
  path: string;
  sizeBytes: number;
  isFocusNoise?: boolean;
}

export interface TimerState {
  sessionType: SessionType;
  status: SessionStatus;
  remainingMs: number;
  totalDurationMs: number;
  taskName: string;
  /** How many focus sessions completed in current cycle (0 to interval-1) */
  cycleCount: number;
  /** Total completed focus sessions today */
  completedTodayCount: number;
  /** Active focus ms accumulated today */
  activeFocusMsToday: number;
  /** Active focus ms in this session so far (excludes paused time) */
  sessionActiveFocusMs: number;
  startedAt: number | null; // unix ms
  pausedAt: number | null;  // unix ms
  sessionId: string | null; // UUID for dedup
}

export interface SessionRecord {
  id: string;
  sessionType: SessionType;
  taskName: string | null;
  configuredDurationMs: number;
  startedAt: number; // unix ms
  endedAt: number;   // unix ms
  activeFocusMs: number;
  status: SessionStatus;
}

export interface DailyStats {
  date: string; // YYYY-MM-DD
  totalFocusMs: number;
  completedSessions: number;
  goalReached: boolean;
}

export interface AppSettings {
  focusDurationMs: number;
  shortBreakDurationMs: number;
  longBreakDurationMs: number;
  longBreakInterval: number; // completed focus sessions before long break
  totalFocusSessions: number; // total completed focus sessions to finish cycle
  dailyGoalMs: number;
  timerStyle: TimerStyle;
  theme: string;
  // Local audio settings
  audioEnabled: boolean;
  audioSource: BackgroundAudioSource;
  audioVolume: number; // 0-1
  audioMode: AudioPlaybackMode;
  audioTrackId: string | null;
  playAudioDuringBreaks: boolean;
  // Break audio settings
  breakAudioEnabled: boolean;
  breakAudioVolume: number; // 0-1
  breakAudioMode: AudioPlaybackMode;
  breakAudioTrackId: string | null;
  breakAudioTrackIds: string[];
  // Notifications & alerts
  notificationsEnabled: boolean;
  audibleNotificationEnabled: boolean;
  alertSoundEnabled: boolean;
  // Floating widget
  widgetVisible: boolean;
  widgetPosition: WidgetPosition | null;
  widgetAlwaysOnTop: boolean;
  widgetDockEdge: 'left' | 'right' | 'top' | 'bottom';
  // History preferences
  historyItemsPerPage: number;
  whiteNoiseVolume?: number;
  softWhiteNoiseVolume?: number;
  showWhiteNoise?: boolean;
  // Backward compatibility legacy fields
  showBrownNoise?: boolean;
  brownNoiseVolume?: number;
  autoStartBreaks?: boolean;
  autoStartFocus?: boolean;
}

export interface WidgetPosition {
  x: number;
  y: number;
  edge: 'left' | 'right' | 'top' | 'bottom';
}

export interface WidgetSyncPayload {
  isCompact: boolean;
  resetTransient?: boolean;
  isHovered?: boolean;
}

export interface TaskItem {
  id: string;
  name: string;
  createdAt: number;
  fromHistory?: boolean;
}

export interface RecoveryState {
  timerState: TimerState;
  savedAt: number; // unix ms
  appVersion: string;
}

// IPC channel names
export const IPC = {
  // Timer control (renderer -> main)
  TIMER_START: 'timer:start',
  TIMER_PAUSE: 'timer:pause',
  TIMER_RESUME: 'timer:resume',
  TIMER_SKIP: 'timer:skip',
  TIMER_RESTART: 'timer:restart',
  TIMER_STOP: 'timer:stop',

  // Timer state (main -> renderer, bidirectional)
  TIMER_STATE_UPDATE: 'timer:state-update',
  TIMER_STATE_GET: 'timer:state-get',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_RESET: 'settings:reset',
  SETTINGS_UPDATE: 'settings:update',

  // Session history
  HISTORY_GET: 'history:get',
  HISTORY_DELETE: 'history:delete',
  HISTORY_CLEAR: 'history:clear',
  HISTORY_EXPORT_CSV: 'history:export-csv',

  // Tasks
  TASKS_LIST: 'tasks:list',
  TASKS_CREATE: 'tasks:create',

  // Analytics
  ANALYTICS_GET: 'analytics:get',
  ANALYTICS_DAILY: 'analytics:daily',
  ANALYTICS_STREAKS: 'analytics:streaks',

  // Widget
  WIDGET_SHOW: 'widget:show',
  WIDGET_HIDE: 'widget:hide',
  WIDGET_SET_COMPACT: 'widget:set-compact',
  WIDGET_GET_COMPACT: 'widget:get-compact',
  WIDGET_SYNC_STATE: 'widget:sync-state',
  WIDGET_SET_POSITION: 'widget:set-position',
  WIDGET_GET_POSITION: 'widget:get-position',
  WIDGET_DRAG_START: 'widget:drag-start',
  WIDGET_DRAG_MOVE: 'widget:drag-move',
  WIDGET_DRAG_END: 'widget:drag-end',
  MAIN_FOCUS: 'main:focus',
  NAVIGATE: 'navigate',

  // Themes
  THEMES_GET_ALL: 'themes:get-all',
  THEMES_OPEN_FOLDER: 'themes:open-folder',
  THEMES_REFRESH: 'themes:refresh',
  THEMES_UPDATE: 'themes:update',

  // Local audio
  AUDIO_GET_LIBRARY: 'audio:get-library',
  AUDIO_OPEN_FOLDER: 'audio:open-folder',
  AUDIO_REFRESH_LIBRARY: 'audio:refresh-library',
  AUDIO_GET_BREAK_LIBRARY: 'audio:get-break-library',
  AUDIO_OPEN_BREAK_FOLDER: 'audio:open-break-folder',
  AUDIO_REFRESH_BREAK_LIBRARY: 'audio:refresh-break-library',
  AUDIO_SOFT_WHITE_NOISE_STATUS: 'audio:soft-white-noise-status',
  AUDIO_ALERT: 'audio:alert',

  // Notifications
  NOTIFY: 'notify',

  // Recovery
  RECOVERY_GET: 'recovery:get',
  RECOVERY_RESUME: 'recovery:resume',
  RECOVERY_DISMISS: 'recovery:dismiss',

  // App
  APP_VERSION: 'app:version',
  OPEN_EXTERNAL: 'open-external',
} as const;

export type IpcChannels = typeof IPC[keyof typeof IPC];
