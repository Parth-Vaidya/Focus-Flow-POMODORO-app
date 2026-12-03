import { Tray, Menu } from 'electron';
import { TimerState } from '../shared/types';
import { TimerEngine } from '../core/timer/timerEngine';
import { WindowManager } from './windowManager';
import { getFocusFlowIcon } from './appIcon';

interface TrayManagerArgs {
  windowManager: WindowManager;
  timerEngine: TimerEngine;
  onQuitRequested: () => void;
}

/**
 * Manages the persistent Windows system tray icon and context menu lifecycle.
 * Holds a strong reference to the Tray instance to prevent garbage collection.
 */
export class TrayManager {
  private tray: Tray | null = null;
  private windowManager: WindowManager;
  private timerEngine: TimerEngine;
  private onQuitRequested: () => void;
  private lastSessionActive: boolean | null = null;
  private isDestroyed = false;

  constructor({ windowManager, timerEngine, onQuitRequested }: TrayManagerArgs) {
    this.windowManager = windowManager;
    this.timerEngine = timerEngine;
    this.onQuitRequested = onQuitRequested;
  }

  init(): void {
    if (this.isDestroyed) return;
    if (this.tray && !this.tray.isDestroyed()) {
      return;
    }

    const icon = getFocusFlowIcon();
    this.tray = new Tray(icon);
    this.tray.setToolTip('FocusFlow');

    this.tray.on('click', () => {
      void this.windowManager.focusMainWindow();
    });

    this.updateMenu(this.timerEngine.getState(), true);
  }

  updateMenu(state: TimerState, force = false): void {
    if (this.isDestroyed || !this.tray || this.tray.isDestroyed()) return;

    const isSessionActive = state.status === 'running' || state.status === 'paused';
    if (!force && isSessionActive === this.lastSessionActive) {
      return;
    }
    this.lastSessionActive = isSessionActive;

    const menuTemplate: Electron.MenuItemConstructorOptions[] = [
      {
        label: 'Open FocusFlow',
        click: () => {
          void this.windowManager.focusMainWindow();
        },
      },
      {
        label: 'Show Floating Widget',
        enabled: isSessionActive,
        click: () => {
          this.windowManager.showWidget();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit FocusFlow',
        click: () => {
          this.onQuitRequested();
        },
      },
    ];

    const contextMenu = Menu.buildFromTemplate(menuTemplate);
    this.tray.setContextMenu(contextMenu);
  }

  destroy(): void {
    this.isDestroyed = true;
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }
}
