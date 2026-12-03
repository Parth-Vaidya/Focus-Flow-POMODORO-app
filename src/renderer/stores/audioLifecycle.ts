import { useTimerStore } from './timerStore';
import { useSettingsStore } from './settingsStore';
import { useAudioStore, computeBreakPoolKey } from './audioStore';
import { TimerState, AppSettings, SessionType, BackgroundAudioSource, AudioPlaybackMode } from '../../shared/types';

/**
 * AudioLifecycleCoordinator
 *
 * Coordinates background music playback with the timer lifecycle.
 * - Starts music on focus session start if audio is enabled in settings and tracks exist.
 * - Starts break music on short/long break start if break music is enabled.
 * - Pauses and resumes music cleanly with session pause/resume.
 * - Stops music cleanly on session stop, skip, or completion.
 * - Avoids duplicate playback and never allows focus and break music to overlap.
 * - Handles settings changes (enabled/disabled, volume, track switch, source switch) during sessions safely.
 * - Highly idempotent: 250ms timer ticks are filtered out instantly without overhead.
 * - Never autoplays on app launch or session recovery.
 */
class AudioLifecycleCoordinator {
  private lastStatus: TimerState['status'] = 'idle';
  private lastSessionId: string | null = null;
  private lastSessionType: SessionType = 'focus';
  private lastAudioEnabled: boolean = false;
  private lastAudioSource: BackgroundAudioSource = 'white-noise';
  private lastAudioTrackId: string | null = null;
  private lastAudioVolume: number = 0.5;

  // Break music tracking
  private lastBreakAudioEnabled: boolean = false;
  private lastBreakAudioVolume: number = 0.5;
  private lastBreakAudioTrackId: string | null = null;
  private lastBreakAudioTrackIdsKey: string = '';
  private lastBreakAudioMode: AudioPlaybackMode = 'sequential';

  private operationGeneration = 0;
  private isInitialized = false;
  private unsubscribers: Array<() => void> = [];

  public init(): () => void {
    if (this.isInitialized) {
      return () => this.destroy();
    }
    this.isInitialized = true;

    // Snapshot current state
    const initialTimer = useTimerStore.getState().timerState;
    const initialSettings = useSettingsStore.getState().settings;

    this.lastStatus = initialTimer.status;
    this.lastSessionId = initialTimer.sessionId;
    this.lastSessionType = initialTimer.sessionType;
    this.lastAudioEnabled = initialSettings.audioEnabled;
    this.lastAudioSource = initialSettings.audioSource || 'white-noise';
    this.lastAudioTrackId = initialSettings.audioTrackId;
    this.lastAudioVolume = initialSettings.audioVolume;

    this.lastBreakAudioEnabled = initialSettings.breakAudioEnabled;
    this.lastBreakAudioVolume = initialSettings.breakAudioVolume ?? 0.5;
    this.lastBreakAudioTrackId = initialSettings.breakAudioTrackId;
    this.lastBreakAudioTrackIdsKey = computeBreakPoolKey(initialSettings.breakAudioTrackIds || []);
    this.lastBreakAudioMode = initialSettings.breakAudioMode || 'sequential';

    // Subscribe to timer state updates
    const unsubTimer = useTimerStore.subscribe((state) => {
      this.handleTimerStateChange(state.timerState);
    });

    // Subscribe to settings updates
    const unsubSettings = useSettingsStore.subscribe((state) => {
      this.handleSettingsChange(state.settings);
    });

    this.unsubscribers = [unsubTimer, unsubSettings];

    return () => this.destroy();
  }

  public destroy(): void {
    this.unsubscribers.forEach(unsub => unsub());
    this.unsubscribers = [];
    this.isInitialized = false;
    this.operationGeneration++;
  }

  private handleTimerStateChange(timerState: TimerState): void {
    const statusChanged = timerState.status !== this.lastStatus;
    const sessionChanged = timerState.sessionId !== this.lastSessionId;
    const typeChanged = timerState.sessionType !== this.lastSessionType;

    // Fast-path: Normal 250ms tick during running session. Do nothing.
    if (!statusChanged && !sessionChanged && !typeChanged) {
      return;
    }

    const previousStatus = this.lastStatus;
    this.lastStatus = timerState.status;
    this.lastSessionId = timerState.sessionId;
    this.lastSessionType = timerState.sessionType;

    const settings = useSettingsStore.getState().settings;
    const audioStore = useAudioStore.getState();

    // 1. Session stopped, skipped, completed, or returned to idle
    if (timerState.status === 'idle') {
      this.operationGeneration++;
      audioStore.stopPlayback();
      return;
    }

    // 2. Session paused
    if (timerState.status === 'paused') {
      this.operationGeneration++;
      audioStore.pausePlayback();
      return;
    }

    // 3. Session running
    if (timerState.status === 'running') {
      const isBreak = timerState.sessionType === 'short-break' || timerState.sessionType === 'long-break';

      if (isBreak) {
        // Break session running
        // Stop any active focus audio so it never overlaps
        if (audioStore.currentSessionAudioType === 'focus') {
          audioStore.stopPlayback();
        }

        if (!settings.breakAudioEnabled) {
          audioStore.stopPlayback();
          return;
        }

        // Respect user manual pause: do not autoplay if user intentionally paused BGM
        if (audioStore.isManuallyPaused) {
          return;
        }

        // Resuming from pause on the same break session
        if (previousStatus === 'paused' && !sessionChanged && audioStore.currentSessionAudioType === 'break') {
          const resumeGen = ++this.operationGeneration;
          audioStore.resumePlayback().then(resumed => {
            if (!resumed && resumeGen === this.operationGeneration) {
              const current = useTimerStore.getState().timerState;
              const currentSettings = useSettingsStore.getState().settings;
              if (
                current.status === 'running' &&
                current.sessionId === timerState.sessionId &&
                (current.sessionType === 'short-break' || current.sessionType === 'long-break') &&
                currentSettings.breakAudioEnabled
              ) {
                this.startPlaybackForBreakSession(timerState, currentSettings);
              }
            }
          });
          return;
        }

        // Start break music if enabled
        if (!audioStore.isPlaying || audioStore.currentSessionAudioType !== 'break') {
          this.startPlaybackForBreakSession(timerState, settings);
        }
      } else {
        // Focus session running
        // Stop any active break audio so it never overlaps
        if (audioStore.currentSessionAudioType === 'break') {
          audioStore.stopPlayback();
        }

        if (!settings.audioEnabled) {
          audioStore.stopPlayback();
          return;
        }

        // Respect user manual pause: do not autoplay if user intentionally paused BGM
        if (audioStore.isManuallyPaused) {
          return;
        }

        // Resuming from pause on the same focus session
        if (previousStatus === 'paused' && !sessionChanged && audioStore.currentSessionAudioType === 'focus') {
          const resumeGen = ++this.operationGeneration;
          audioStore.resumePlayback().then(resumed => {
            if (!resumed && resumeGen === this.operationGeneration) {
              const current = useTimerStore.getState().timerState;
              const currentSettings = useSettingsStore.getState().settings;
              if (
                current.status === 'running' &&
                current.sessionId === timerState.sessionId &&
                current.sessionType === 'focus' &&
                currentSettings.audioEnabled
              ) {
                this.startPlaybackForFocusSession(timerState, currentSettings);
              }
            }
          });
          return;
        }

        // Starting or restarting focus playback if not already playing focus audio
        if (!audioStore.isPlaying || audioStore.currentSessionAudioType !== 'focus') {
          this.startPlaybackForFocusSession(timerState, settings);
        }
      }
    }
  }

  private async startPlaybackForFocusSession(timerState: TimerState, settings: AppSettings): Promise<void> {
    if (!settings.audioEnabled) {
      return;
    }
    const generation = ++this.operationGeneration;
    const audioStore = useAudioStore.getState();
    const source = settings.audioSource || 'white-noise';

    if (source === 'white-noise') {
      const ok = await audioStore.playSoftWhiteNoise();
      if (!ok || generation !== this.operationGeneration) {
        audioStore.stopPlayback();
      }
      return;
    }

    // My Music (local tracks):
    let tracks = audioStore.tracks;
    if (!tracks || tracks.length === 0) {
      tracks = await audioStore.refreshLibrary();
    }

    // Abort if superseded while loading library
    if (generation !== this.operationGeneration) return;

    const currentTimer = useTimerStore.getState().timerState;
    const currentSettings = useSettingsStore.getState().settings;
    if (
      currentTimer.status !== 'running' ||
      currentTimer.sessionId !== timerState.sessionId ||
      currentTimer.sessionType !== 'focus' ||
      !currentSettings.audioEnabled
    ) {
      audioStore.stopPlayback();
      return;
    }

    if (!tracks || tracks.length === 0) {
      audioStore.stopPlayback();
      return; // No tracks available in user library, fail gracefully
    }

    let targetTrackId: string | null = audioStore.currentPlaybackTrackId;
    if (!targetTrackId || !tracks.some(t => t.id === targetTrackId)) {
      targetTrackId = currentSettings.audioTrackId;
    }
    if (!targetTrackId || !tracks.some(t => t.id === targetTrackId)) {
      targetTrackId = tracks[0].id;
    }

    const ok = await audioStore.playTrack(targetTrackId);

    // Abort if superseded or stopped while waiting for play()
    if (generation !== this.operationGeneration) {
      audioStore.stopPlayback();
      return;
    }

    const latestTimer = useTimerStore.getState().timerState;
    const latestSettings = useSettingsStore.getState().settings;

    if (
      latestTimer.status !== 'running' ||
      latestTimer.sessionId !== timerState.sessionId ||
      latestTimer.sessionType !== 'focus' ||
      !latestSettings.audioEnabled
    ) {
      audioStore.stopPlayback();
    }
  }

  private async startPlaybackForBreakSession(timerState: TimerState, settings: AppSettings): Promise<void> {
    if (!settings.breakAudioEnabled) {
      return;
    }
    const generation = ++this.operationGeneration;
    const audioStore = useAudioStore.getState();

    let tracks = audioStore.breakTracks;
    if (!tracks || tracks.length === 0) {
      tracks = await audioStore.refreshBreakLibrary();
    }

    // Abort if superseded while loading library
    if (generation !== this.operationGeneration) return;

    const currentTimer = useTimerStore.getState().timerState;
    const currentSettings = useSettingsStore.getState().settings;
    if (
      currentTimer.status !== 'running' ||
      currentTimer.sessionId !== timerState.sessionId ||
      (currentTimer.sessionType !== 'short-break' && currentTimer.sessionType !== 'long-break') ||
      !currentSettings.breakAudioEnabled
    ) {
      audioStore.stopPlayback();
      return;
    }

    if (!tracks || tracks.length === 0) {
      audioStore.stopPlayback();
      return; // No break tracks available, continue timer gracefully
    }

    await audioStore.startBreakSessionPlayback(timerState.sessionId);

    if (generation !== this.operationGeneration) {
      audioStore.stopPlayback();
      return;
    }

    const latestTimer = useTimerStore.getState().timerState;
    const latestSettings = useSettingsStore.getState().settings;

    if (
      latestTimer.status !== 'running' ||
      latestTimer.sessionId !== timerState.sessionId ||
      (latestTimer.sessionType !== 'short-break' && latestTimer.sessionType !== 'long-break') ||
      !latestSettings.breakAudioEnabled
    ) {
      audioStore.stopPlayback();
    }
  }

  private handleSettingsChange(settings: AppSettings): void {
    const timerState = useTimerStore.getState().timerState;
    const audioStore = useAudioStore.getState();
    const isBreak = timerState.sessionType === 'short-break' || timerState.sessionType === 'long-break';

    // 1. Focus Audio enabled toggle
    if (settings.audioEnabled !== this.lastAudioEnabled) {
      this.lastAudioEnabled = settings.audioEnabled;
      if (!isBreak) {
        if (!settings.audioEnabled) {
          audioStore.stopPlayback();
        } else if (timerState.status === 'running' && !audioStore.isPlaying && !audioStore.isManuallyPaused) {
          this.startPlaybackForFocusSession(timerState, settings);
        }
      }
    }

    // 2. Break Audio enabled toggle
    if (settings.breakAudioEnabled !== this.lastBreakAudioEnabled) {
      this.lastBreakAudioEnabled = settings.breakAudioEnabled;
      if (isBreak) {
        if (!settings.breakAudioEnabled) {
          audioStore.stopPlayback();
        } else if (timerState.status === 'running' && !audioStore.isPlaying && !audioStore.isManuallyPaused) {
          this.startPlaybackForBreakSession(timerState, settings);
        }
      }
    }

    // 3. Focus volume adjustment
    if (typeof settings.audioVolume === 'number' && Math.abs(settings.audioVolume - this.lastAudioVolume) > 0.001) {
      this.lastAudioVolume = settings.audioVolume;
      if (!isBreak && Math.abs(settings.audioVolume - audioStore.volume) > 0.001) {
        audioStore.applyLiveVolume(settings.audioVolume);
      }
    }

    // 4. Break volume adjustment
    const breakVol = typeof settings.breakAudioVolume === 'number' ? settings.breakAudioVolume : 0.5;
    if (Math.abs(breakVol - this.lastBreakAudioVolume) > 0.001) {
      this.lastBreakAudioVolume = breakVol;
      if (isBreak && Math.abs(breakVol - audioStore.breakVolume) > 0.001) {
        audioStore.applyLiveBreakVolume(breakVol);
      }
    }

    // 6. Focus track selection change during active session playback in My Music
    if (settings.audioTrackId !== this.lastAudioTrackId) {
      this.lastAudioTrackId = settings.audioTrackId;
      if (
        !isBreak &&
        audioStore.isPlaying &&
        !audioStore.isPlayingPreview &&
        audioStore.currentSessionAudioType === 'focus' &&
        (settings.audioSource || 'white-noise') === 'tracks' &&
        settings.audioTrackId &&
        settings.audioTrackId !== audioStore.currentPlaybackTrackId &&
        timerState.status === 'running' &&
        settings.audioEnabled
      ) {
        audioStore.playTrack(settings.audioTrackId, 0);
      }
    }

    // 7. Break track selection change during active break playback
    if (settings.breakAudioTrackId !== this.lastBreakAudioTrackId) {
      this.lastBreakAudioTrackId = settings.breakAudioTrackId;
      if (
        isBreak &&
        audioStore.isPlaying &&
        !audioStore.isPlayingBreakPreview &&
        audioStore.currentSessionAudioType === 'break' &&
        settings.breakAudioTrackId &&
        settings.breakAudioTrackId !== audioStore.currentPlaybackTrackId &&
        timerState.status === 'running' &&
        settings.breakAudioEnabled
      ) {
        audioStore.playBreakTrack(settings.breakAudioTrackId, 0);
      }
    }

    // 8. Break playlist selection or playback mode change
    const currentBreakTrackIdsKey = computeBreakPoolKey(settings.breakAudioTrackIds || []);
    const currentBreakMode: AudioPlaybackMode = settings.breakAudioMode || 'sequential';
    const poolSelectionChanged = currentBreakTrackIdsKey !== this.lastBreakAudioTrackIdsKey;
    const breakModeChanged = currentBreakMode !== this.lastBreakAudioMode;

    if (poolSelectionChanged || breakModeChanged) {
      this.lastBreakAudioTrackIdsKey = currentBreakTrackIdsKey;
      this.lastBreakAudioMode = currentBreakMode;
      audioStore.reconcileBreakPool(breakModeChanged && currentBreakMode === 'shuffle');
    }

    // 9. Focus audio source change (Soft White Noise <-> My Music)
    const currentSource = settings.audioSource || 'white-noise';
    if (currentSource !== this.lastAudioSource) {
      this.lastAudioSource = currentSource;
      if (!isBreak && timerState.status === 'running' && settings.audioEnabled && !audioStore.isManuallyPaused) {
        audioStore.stopPlayback();
        this.startPlaybackForFocusSession(timerState, settings);
      }
    }
  }
}

export const audioLifecycleCoordinator = new AudioLifecycleCoordinator();

export function initAudioLifecycle(): () => void {
  return audioLifecycleCoordinator.init();
}
