import { BrowserWindow, screen, app, Rectangle } from 'electron';
import path from 'path';
import { TimerEngine } from '../core/timer/timerEngine';
import { PreferencesStore } from '../core/persistence/preferences';
import { TimerState, WidgetPosition, WidgetSyncPayload, IPC, AppSettings, ThemeDefinition } from '../shared/types';
import { WIDGET_WIDTH, WIDGET_HEIGHT, COMPACT_WIDGET_WIDTH, COMPACT_WIDGET_HEIGHT, WIDGET_MARGIN } from '../shared/constants';
import { getFocusFlowIcon } from './appIcon';

const isDev = process.env.NODE_ENV === 'development';
const RENDERER_URL = 'http://localhost:5173';

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private widgetWindow: BrowserWindow | null = null;
  private timerEngine: TimerEngine;
  private prefs: PreferencesStore;
  private isWidgetDismissed = false;
  private isQuitting = false;
  private isMainWindowDeliberatelyClosed = false;
  private isWidgetCompact = false;
  private isProgrammaticMove = false;
  private dragStartOffset: { x: number; y: number } | null = null;
  private dragWorkArea: Rectangle | null = null;
  private mainWindowPromise: Promise<BrowserWindow> | null = null;
  private wakeSyncTimer: NodeJS.Timeout | null = null;

  constructor({ timerEngine, prefs }: { timerEngine: TimerEngine; prefs: PreferencesStore }) {
    this.timerEngine = timerEngine;
    this.prefs = prefs;
  }

  setQuitting(val: boolean): void {
    this.isQuitting = val;
    if (val && this.wakeSyncTimer) {
      clearTimeout(this.wakeSyncTimer);
      this.wakeSyncTimer = null;
    }
  }

  getWidgetCompact(): boolean {
    return this.isWidgetCompact;
  }

  isCursorInsideWidget(): boolean {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed() || !this.widgetWindow.isVisible()) {
      return false;
    }
    const cursor = screen.getCursorScreenPoint();
    const bounds = this.widgetWindow.getBounds();
    return (
      cursor.x >= bounds.x &&
      cursor.x < bounds.x + bounds.width &&
      cursor.y >= bounds.y &&
      cursor.y < bounds.y + bounds.height
    );
  }

  private sendWidgetSyncState(resetTransient = false, isHovered?: boolean): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed() && !this.widgetWindow.webContents.isDestroyed()) {
      const payload: WidgetSyncPayload = {
        isCompact: this.isWidgetCompact,
        resetTransient,
        ...(typeof isHovered === 'boolean' ? { isHovered } : {}),
      };
      this.widgetWindow.webContents.send(IPC.WIDGET_SYNC_STATE, payload);
    }
  }

  async createMainWindow(): Promise<BrowserWindow> {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      if (this.mainWindow.isMinimized()) {
        this.mainWindow.restore();
      }
      if (!this.mainWindow.isVisible()) {
        this.mainWindow.show();
      }
      this.mainWindow.focus();
      return this.mainWindow;
    }

    if (this.mainWindowPromise) {
      return this.mainWindowPromise;
    }

    this.mainWindowPromise = (async () => {
      try {
        const primaryDisplay = screen.getPrimaryDisplay();
        const { workArea } = primaryDisplay;

        const targetWidth = 560;
        const targetHeight = 700;

        // Respect available screen workArea
        const width = Math.min(targetWidth, workArea.width);
        const height = Math.min(targetHeight, workArea.height);

        // Keep window centered on open
        const x = Math.round(workArea.x + (workArea.width - width) / 2);
        const y = Math.round(workArea.y + (workArea.height - height) / 2);

        const appIcon = getFocusFlowIcon();
        this.mainWindow = new BrowserWindow({
          width,
          height,
          x,
          y,
          minWidth: 440,
          minHeight: 560,
          center: true,
          show: false,
          backgroundColor: '#0f0f14',
          ...(!appIcon.isEmpty() ? { icon: appIcon } : {}),
          titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
          webPreferences: {
            preload: path.join(__dirname, '../preload/index.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false, // needed for preload
            webSecurity: true,
          },
        });

        // Register ready-to-show BEFORE loadURL so it catches the event
        this.mainWindow.once('ready-to-show', () => {
          this.mainWindow?.show();
          this.mainWindow?.focus();
        });

        this.mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
          console.error(`Main window failed to load ${url}: [${code}] ${desc}`);
        });

        this.mainWindow.on('close', (e) => {
          if (this.isQuitting) {
            return;
          }

          const timerState = this.timerEngine.getState();
          const isSessionActive = timerState.status === 'running' || timerState.status === 'paused';

          if (isSessionActive) {
            // Active session or break: do NOT quit or destroy. Hide main window.
            e.preventDefault();
            this.isMainWindowDeliberatelyClosed = true;
            this.mainWindow?.hide();
          } else {
            // Idle: user closed window while idle.
            // On non-macOS, destroy the widget window too so app shuts down cleanly.
            if (process.platform !== 'darwin') {
              if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
                this.widgetWindow.destroy();
                this.widgetWindow = null;
              }
            }
          }
        });

        this.mainWindow.on('closed', () => {
          this.mainWindow = null;
        });

        if (isDev) {
          await this.mainWindow.loadURL(RENDERER_URL + '/index.html');
        } else {
          await this.mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
        }

        // Ensure window is shown even if ready-to-show fired during loadURL
        if (this.mainWindow && !this.mainWindow.isVisible()) {
          this.mainWindow.show();
          this.mainWindow.focus();
        }

        return this.mainWindow;
      } finally {
        this.mainWindowPromise = null;
      }
    })();

    return this.mainWindowPromise;
  }

  async createWidgetWindow(show = false): Promise<BrowserWindow> {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      if (show && !this.widgetWindow.isVisible()) {
        this.widgetWindow.show();
      }
      return this.widgetWindow;
    }

    const pos = this.getWidgetPosition();
    const initialWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const initialHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;

    this.widgetWindow = new BrowserWindow({
      width: initialWidth,
      height: initialHeight,
      x: pos.x,
      y: pos.y,
      frame: false,
      transparent: true,
      alwaysOnTop: this.prefs.get('widgetAlwaysOnTop') !== false,
      skipTaskbar: true,
      resizable: false,
      movable: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false, // needed for preload
        webSecurity: true,
      },
    });

    this.applyWidgetAlwaysOnTop();

    if (show) {
      this.widgetWindow.once('ready-to-show', () => {
        this.widgetWindow?.show();
        this.applyWidgetAlwaysOnTop();
      });
    }

    this.widgetWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
      console.error(`Widget window failed to load ${url}: [${code}] ${desc}`);
    });

    this.widgetWindow.webContents.on('did-finish-load', () => {
      this.sendWidgetSyncState(true);
      if (this.widgetWindow && !this.widgetWindow.isDestroyed() && !this.widgetWindow.webContents.isDestroyed()) {
        this.widgetWindow.webContents.send(IPC.TIMER_STATE_UPDATE, JSON.stringify(this.timerEngine.getState()));
      }
    });

    this.widgetWindow.webContents.on('render-process-gone', (_e, details) => {
      if (this.isQuitting || details.reason === 'clean-exit') return;
      console.warn(`Widget renderer exited unexpectedly (${details.reason}), reloading...`);
      if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
        this.widgetWindow.webContents.reload();
      }
    });

    this.widgetWindow.on('moved', () => {
      if (this.isProgrammaticMove) return;
      if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
        const [x, y] = this.widgetWindow.getPosition();
        const [w, h] = this.widgetWindow.getSize();
        const edge = this.calculateNearestEdge(x, y, w, h);
        const position: WidgetPosition = { x, y, edge };
        this.prefs.set('widgetPosition', position);
      }
    });

    this.widgetWindow.on('closed', () => {
      this.widgetWindow = null;
    });

    if (isDev) {
      await this.widgetWindow.loadURL(RENDERER_URL + '/widget.html');
    } else {
      await this.widgetWindow.loadFile(path.join(__dirname, '../../dist/widget.html'));
    }

    if (show && this.widgetWindow && !this.widgetWindow.isVisible()) {
      this.widgetWindow.show();
      this.applyWidgetAlwaysOnTop();
    }

    return this.widgetWindow;
  }

  private calculateNearestEdge(
    x: number,
    y: number,
    width = WIDGET_WIDTH,
    height = WIDGET_HEIGHT
  ): 'left' | 'right' | 'top' | 'bottom' {
    const display = screen.getDisplayMatching({ x, y, width, height }) || screen.getPrimaryDisplay();
    const { workArea } = display;

    const distLeft = Math.abs(x - (workArea.x + WIDGET_MARGIN));
    const distRight = Math.abs((workArea.x + workArea.width - width - WIDGET_MARGIN) - x);
    const distTop = Math.abs(y - (workArea.y + WIDGET_MARGIN));
    const distBottom = Math.abs((workArea.y + workArea.height - height - WIDGET_MARGIN) - y);

    const minDist = Math.min(distLeft, distRight, distTop, distBottom);
    if (minDist === distRight) return 'right';
    if (minDist === distLeft) return 'left';
    if (minDist === distTop) return 'top';
    return 'bottom';
  }

  setWidgetCompact(compact: boolean): { ok: boolean; isCompact: boolean; isHovered: boolean } {
    this.isWidgetCompact = compact;
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
      return { ok: true, isCompact: compact, isHovered: false };
    }

    const targetWidth = compact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const targetHeight = compact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;
    const [currentX, currentY] = this.widgetWindow.getPosition();
    const [currentWidth, currentHeight] = this.widgetWindow.getSize();

    if (currentWidth === targetWidth && currentHeight === targetHeight) {
      const hovered = !compact && this.isCursorInsideWidget();
      this.sendWidgetSyncState(true, hovered);
      return { ok: true, isCompact: compact, isHovered: hovered };
    }

    const display = screen.getDisplayMatching({
      x: currentX,
      y: currentY,
      width: currentWidth,
      height: currentHeight,
    }) || screen.getPrimaryDisplay();
    const { workArea } = display;

    let newX = currentX;
    let newY = currentY;

    // Anchor logic: preserve dock edge position
    const isCloserToRight = (currentX + currentWidth / 2) > (workArea.x + workArea.width / 2);
    if (isCloserToRight) {
      newX = currentX + (currentWidth - targetWidth);
    }

    const isCloserToBottom = (currentY + currentHeight / 2) > (workArea.y + workArea.height / 2);
    if (isCloserToBottom) {
      newY = currentY + (currentHeight - targetHeight);
    }

    // Clamp coordinates within workArea
    newX = Math.round(Math.max(workArea.x + WIDGET_MARGIN, Math.min(newX, workArea.x + workArea.width - targetWidth - WIDGET_MARGIN)));
    newY = Math.round(Math.max(workArea.y + WIDGET_MARGIN, Math.min(newY, workArea.y + workArea.height - targetHeight - WIDGET_MARGIN)));

    this.isProgrammaticMove = true;
    this.widgetWindow.setBounds({
      x: newX,
      y: newY,
      width: Math.round(targetWidth),
      height: Math.round(targetHeight),
    });
    this.applyWidgetAlwaysOnTop();

    const hovered = !compact && this.isCursorInsideWidget();
    this.sendWidgetSyncState(true, hovered);

    const edge = this.calculateNearestEdge(newX, newY, targetWidth, targetHeight);
    this.prefs.set('widgetPosition', { x: newX, y: newY, edge });

    setTimeout(() => {
      this.isProgrammaticMove = false;
    }, 150);

    return { ok: true, isCompact: compact, isHovered: hovered };
  }

  handleSystemSuspend(): void {
    this.dragStartOffset = null;
    this.dragWorkArea = null;
    this.isProgrammaticMove = false;
    this.sendWidgetSyncState(true, false);
  }

  handleSystemResume(): void {
    this.dragStartOffset = null;
    this.dragWorkArea = null;
    this.isProgrammaticMove = false;
    this.reconcileWidgetAfterWake();

    if (this.wakeSyncTimer) {
      clearTimeout(this.wakeSyncTimer);
    }
    this.wakeSyncTimer = setTimeout(() => {
      this.wakeSyncTimer = null;
      this.reconcileWidgetAfterWake();
    }, 350);
  }

  reconcileWidgetAfterWake(): void {
    if (this.isQuitting) return;

    const state = this.timerEngine.getState();
    this.syncWidgetWithTimerState(state);

    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      const targetWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
      const targetHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;
      const [curX, curY] = this.widgetWindow.getPosition();
      const [curW, curH] = this.widgetWindow.getSize();

      const display = screen.getDisplayMatching({
        x: curX,
        y: curY,
        width: Math.max(curW, 1),
        height: Math.max(curH, 1),
      }) || screen.getPrimaryDisplay();
      const { workArea } = display;

      const clampedX = Math.round(
        Math.max(workArea.x + WIDGET_MARGIN, Math.min(curX, workArea.x + workArea.width - targetWidth - WIDGET_MARGIN))
      );
      const clampedY = Math.round(
        Math.max(workArea.y + WIDGET_MARGIN, Math.min(curY, workArea.y + workArea.height - targetHeight - WIDGET_MARGIN))
      );

      if (curX !== clampedX || curY !== clampedY || curW !== targetWidth || curH !== targetHeight) {
        this.isProgrammaticMove = true;
        this.widgetWindow.setBounds({
          x: clampedX,
          y: clampedY,
          width: Math.round(targetWidth),
          height: Math.round(targetHeight),
        });
        setTimeout(() => {
          this.isProgrammaticMove = false;
        }, 150);
      }

      this.applyWidgetAlwaysOnTop();
      this.sendWidgetSyncState(true, false);
      if (!this.widgetWindow.webContents.isDestroyed()) {
        this.widgetWindow.webContents.send(IPC.TIMER_STATE_UPDATE, JSON.stringify(state));
      }
    }
  }

  handleDragStart(screenX: number, screenY: number): void {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) return;
    const intX = Math.round(screenX);
    const intY = Math.round(screenY);
    if (!Number.isFinite(intX) || !Number.isFinite(intY)) return;

    this.isProgrammaticMove = true;
    const [winX, winY] = this.widgetWindow.getPosition();
    this.dragStartOffset = { x: intX - winX, y: intY - winY };

    const targetWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const targetHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;
    const [currentW, currentH] = this.widgetWindow.getSize();
    if (currentW !== targetWidth || currentH !== targetHeight) {
      this.widgetWindow.setBounds({
        x: winX,
        y: winY,
        width: targetWidth,
        height: targetHeight,
      });
    }

    const display = screen.getDisplayNearestPoint({ x: intX, y: intY }) || screen.getPrimaryDisplay();
    this.dragWorkArea = display.workArea;
  }

  handleDragMove(screenX: number, screenY: number): void {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed() || !this.dragStartOffset) return;

    const intX = Math.round(screenX);
    const intY = Math.round(screenY);
    if (!Number.isFinite(intX) || !Number.isFinite(intY)) return;

    const targetWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const targetHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;

    // Fast-path: reuse cached workArea unless pointer moved outside current monitor
    let workArea = this.dragWorkArea;
    if (
      !workArea ||
      intX < workArea.x ||
      intX > workArea.x + workArea.width ||
      intY < workArea.y ||
      intY > workArea.y + workArea.height
    ) {
      const display = screen.getDisplayNearestPoint({ x: intX, y: intY }) || screen.getPrimaryDisplay();
      workArea = display.workArea;
      this.dragWorkArea = workArea;
    }

    const rawX = intX - this.dragStartOffset.x;
    const rawY = intY - this.dragStartOffset.y;

    // Clamp coordinates strictly within workArea as integers
    const clampedX = Math.round(Math.max(workArea.x, Math.min(rawX, workArea.x + workArea.width - targetWidth)));
    const clampedY = Math.round(Math.max(workArea.y, Math.min(rawY, workArea.y + workArea.height - targetHeight)));

    if (Number.isFinite(clampedX) && Number.isFinite(clampedY)) {
      const [currentX, currentY] = this.widgetWindow.getPosition();
      const [currentW, currentH] = this.widgetWindow.getSize();
      if (currentX !== clampedX || currentY !== clampedY || currentW !== targetWidth || currentH !== targetHeight) {
        this.widgetWindow.setBounds({
          x: clampedX,
          y: clampedY,
          width: targetWidth,
          height: targetHeight,
        });
      }
    }
  }

  handleDragEnd(): void {
    this.dragWorkArea = null;
    if (!this.widgetWindow || this.widgetWindow.isDestroyed() || !this.dragStartOffset) {
      this.dragStartOffset = null;
      this.isProgrammaticMove = false;
      return;
    }
    this.dragStartOffset = null;

    const [finalX, finalY] = this.widgetWindow.getPosition();
    const [w, h] = this.widgetWindow.getSize();
    const edge = this.calculateNearestEdge(finalX, finalY, w, h);

    // Snap to nearest dock edge with WIDGET_MARGIN and persist position
    this.setWidgetPosition({ x: Math.round(finalX), y: Math.round(finalY), edge });
  }

  private getWidgetPosition(): { x: number; y: number } {
    const savedPos = this.prefs.get('widgetPosition') as WidgetPosition | null;
    const primaryDisplay = screen.getPrimaryDisplay();
    const currentWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const currentHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;

    if (savedPos && typeof savedPos.x === 'number' && typeof savedPos.y === 'number') {
      const allDisplays = screen.getAllDisplays();
      const matchingDisplay = allDisplays.find(d => {
        const wa = d.workArea;
        return savedPos.x < wa.x + wa.width &&
               savedPos.x + COMPACT_WIDGET_WIDTH > wa.x &&
               savedPos.y < wa.y + wa.height &&
               savedPos.y + COMPACT_WIDGET_HEIGHT > wa.y;
      }) || primaryDisplay;

      const wa = matchingDisplay.workArea;
      const clampedX = Math.max(wa.x + WIDGET_MARGIN, Math.min(savedPos.x, wa.x + wa.width - currentWidth - WIDGET_MARGIN));
      const clampedY = Math.max(wa.y + WIDGET_MARGIN, Math.min(savedPos.y, wa.y + wa.height - currentHeight - WIDGET_MARGIN));
      return { x: clampedX, y: clampedY };
    }

    const { workArea } = primaryDisplay;
    return {
      x: workArea.x + workArea.width - currentWidth - WIDGET_MARGIN,
      y: workArea.y + Math.floor((workArea.height - currentHeight) / 2),
    };
  }

  syncWidgetWithTimerState(state: TimerState): void {
    const widgetEnabled = this.prefs.get('widgetVisible') !== false;

    if (state.status === 'idle') {
      // The floating widget must not remain visible when FocusFlow is idle
      this.isWidgetDismissed = false;
      if (this.widgetWindow && !this.widgetWindow.isDestroyed() && this.widgetWindow.isVisible()) {
        this.widgetWindow.hide();
      }
      // Reset compact mode for next active session
      if (this.isWidgetCompact) {
        this.setWidgetCompact(false);
      }
      // When the session cycle completes or returns to idle, FocusFlow must remain accessible.
      // Reset deliberate close flag so main window can be displayed.
      this.isMainWindowDeliberatelyClosed = false;

      if (!this.mainWindow || this.mainWindow.isDestroyed()) {
        this.createMainWindow();
      } else {
        if (this.mainWindow.isMinimized()) {
          this.mainWindow.restore();
        }
        if (!this.mainWindow.isVisible()) {
          this.mainWindow.show();
        }
        this.mainWindow.focus();
      }
    } else if (state.status === 'running' || state.status === 'paused') {
      // Keep widget visible during active cycle (focus sessions, short/long breaks, paused states)
      if (widgetEnabled && !this.isWidgetDismissed) {
        if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
          this.createWidgetWindow(true);
        } else if (!this.widgetWindow.isVisible()) {
          this.widgetWindow.show();
          this.applyWidgetAlwaysOnTop();
        }
      }
    }
  }

  broadcastTimerState(state: TimerState): void {
    this.syncWidgetWithTimerState(state);

    const data = JSON.stringify(state);
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('timer:state-update', data);
    }
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.webContents.send('timer:state-update', data);
    }
  }

  broadcastSettings(settings: AppSettings): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(IPC.SETTINGS_UPDATE, settings);
    }
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.webContents.send(IPC.SETTINGS_UPDATE, settings);
    }
  }

  broadcastThemes(themes: { builtIn: ThemeDefinition[]; custom: ThemeDefinition[] }): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(IPC.THEMES_UPDATE, themes);
    }
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.webContents.send(IPC.THEMES_UPDATE, themes);
    }
  }

  broadcastAlertSound(): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(IPC.AUDIO_ALERT);
    }
  }

  async focusMainWindow(): Promise<BrowserWindow> {
    this.isMainWindowDeliberatelyClosed = false;
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      if (this.mainWindow.isMinimized()) {
        this.mainWindow.restore();
      }
      if (!this.mainWindow.isVisible()) {
        this.mainWindow.show();
      }
      this.mainWindow.focus();
      return this.mainWindow;
    }

    return await this.createMainWindow();
  }

  async navigateMainWindow(route: string): Promise<void> {
    const win = await this.focusMainWindow();
    if (!win || win.isDestroyed()) return;

    const sendNavigation = () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.NAVIGATE, route);
      }
    };

    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', () => {
        sendNavigation();
      });
    } else {
      sendNavigation();
    }
  }

  showWidget(): void {
    this.prefs.set('widgetVisible', true);
    this.isWidgetDismissed = false;
    this.broadcastSettings(this.prefs.getAll());
    const state = this.timerEngine.getState();
    if (state.status === 'running' || state.status === 'paused') {
      if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
        this.createWidgetWindow(true);
      } else {
        this.widgetWindow.show();
        this.applyWidgetAlwaysOnTop();
        this.sendWidgetSyncState(true, false);
      }
    }
  }

  hideWidget(isExplicitSettingChange = false): void {
    if (isExplicitSettingChange) {
      this.prefs.set('widgetVisible', false);
    }
    this.isWidgetDismissed = true;
    this.widgetWindow?.hide();
  }

  setWidgetPosition(pos: WidgetPosition): void {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
      this.prefs.set('widgetPosition', pos);
      return;
    }

    const targetWidth = this.isWidgetCompact ? COMPACT_WIDGET_WIDTH : WIDGET_WIDTH;
    const targetHeight = this.isWidgetCompact ? COMPACT_WIDGET_HEIGHT : WIDGET_HEIGHT;

    const intPosX = Math.round(pos.x);
    const intPosY = Math.round(pos.y);

    const display = screen.getDisplayMatching({
      x: intPosX,
      y: intPosY,
      width: targetWidth,
      height: targetHeight,
    }) || screen.getPrimaryDisplay();
    const { workArea } = display;

    let x = intPosX;
    let y = intPosY;

    // Snap to edge
    switch (pos.edge) {
      case 'right':
        x = workArea.x + workArea.width - targetWidth - WIDGET_MARGIN;
        break;
      case 'left':
        x = workArea.x + WIDGET_MARGIN;
        break;
      case 'top':
        y = workArea.y + WIDGET_MARGIN;
        break;
      case 'bottom':
        y = workArea.y + workArea.height - targetHeight - WIDGET_MARGIN;
        break;
    }

    // Clamp
    x = Math.round(Math.max(workArea.x + WIDGET_MARGIN, Math.min(x, workArea.x + workArea.width - targetWidth - WIDGET_MARGIN)));
    y = Math.round(Math.max(workArea.y + WIDGET_MARGIN, Math.min(y, workArea.y + workArea.height - targetHeight - WIDGET_MARGIN)));

    const snappedPosition: WidgetPosition = { x, y, edge: pos.edge };
    this.prefs.set('widgetPosition', snappedPosition);

    this.isProgrammaticMove = true;
    this.widgetWindow.setBounds({
      x,
      y,
      width: Math.round(targetWidth),
      height: Math.round(targetHeight),
    });
    this.applyWidgetAlwaysOnTop();
    this.sendWidgetSyncState(false, !this.isWidgetCompact && this.isCursorInsideWidget());
    setTimeout(() => {
      this.isProgrammaticMove = false;
    }, 150);
  }

  destroyAllWindows(): void {
    this.setQuitting(true);
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.destroy();
    }
    this.widgetWindow = null;
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.destroy();
    }
    this.mainWindow = null;
  }

  setWidgetAlwaysOnTop(value: boolean): void {
    this.prefs.set('widgetAlwaysOnTop', value);
    this.applyWidgetAlwaysOnTop();
  }

  private applyWidgetAlwaysOnTop(): void {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) return;
    const alwaysOnTop = this.prefs.get('widgetAlwaysOnTop') !== false;
    if (alwaysOnTop) {
      this.widgetWindow.setAlwaysOnTop(true, 'screen-saver');
      this.widgetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } else {
      this.widgetWindow.setAlwaysOnTop(false);
      this.widgetWindow.setVisibleOnAllWorkspaces(false);
    }
  }

  getMainWindow(): BrowserWindow | null { return this.mainWindow; }
  getWidgetWindow(): BrowserWindow | null { return this.widgetWindow; }
}
