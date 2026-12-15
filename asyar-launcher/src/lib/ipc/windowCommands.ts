// asyar-launcher/src/lib/ipc/windowCommands.ts
// Tauri command wrappers, re-exported through ./commands (the barrel).
import { invokeSafe } from './invokeSafe';

async function emitExtensionDeeplink(extensionId: string, commandId: string): Promise<void> {
  const { emit } = await import('@tauri-apps/api/event');
  await emit('asyar:deeplink:extension', { extensionId, commandId, args: {} });
}

/** Request the main launcher window to open the built-in Store view. */
export async function openStore(): Promise<void> {
  await emitExtensionDeeplink('store', 'browse');
}

/** Request the main launcher window to open the AI extension builder. */
export async function openCreateExtensionWithAi(): Promise<void> {
  await emitExtensionDeeplink('org.asyar.create-extension', 'build-with-ai');
}

/** Request the main launcher window to open the extension scaffolder. */
export async function openCreateExtension(): Promise<void> {
  await emitExtensionDeeplink('org.asyar.create-extension', 'open');
}
import type { AppWindowInfo, LauncherPlacement } from '../../bindings';

// ── Window ────────────────────────────────────────────────────────────────────

/** Wait two rAFs: long enough for the webview to commit at least one fresh
 * layer-tree / paint after the render process transitions back to visible. */
function twoFrames(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/**
 * Reveal the launcher window. When the panel was hidden, uses a two-phase
 * reveal (prepare at alpha 0 / off-screen, wait for the webview to push a
 * fresh frame, then commit to its final position) so the user doesn't see
 * the stale cached composite from the prior session. When already visible,
 * a single-shot `show` is enough.
 */
/** Mirrors the `asyar_visible` atomic. The JS side reads this to decide
 * between the two-phase reveal and the single-shot `show` fallback. */
export async function isVisible(): Promise<boolean> {
  return invokeSafe<boolean>('is_visible');
}

export async function showWindow(): Promise<void> {
  const wasVisible = await isVisible();
  if (wasVisible) {
    await invokeSafe('show');
    return;
  }
  await invokeSafe('prepare_show');
  await twoFrames();
  const committed = await invokeSafe('commit_show');
  if (committed === null) {
    // prepare_show left the panel mapped at alpha 0 (or off-screen on
    // win/linux). If commit_show never runs, the launcher is invisible
    // but active. Force the single-shot reveal so the user isn't stuck.
    await invokeSafe('show');
  }
}

export async function hideWindow(): Promise<void> {
  await invokeSafe('hide');
}

export async function setFocusLock(locked: boolean): Promise<void> {
  await invokeSafe('set_focus_lock', { locked });
}

export async function quitApp(): Promise<void> {
  await invokeSafe('quit_app');
}

export async function setLauncherHeight(
  height: number,
  deferUntilNextCaCommit?: boolean,
  afterNextPresentationUpdate?: boolean,
): Promise<void> {
  await invokeSafe('set_launcher_height', {
    height,
    deferUntilNextCaCommit,
    afterNextPresentationUpdate,
  });
}

export async function setUiScale(scale: number): Promise<void> {
  await invokeSafe('set_ui_scale', { scale });
}

export async function confirmLauncherPaint(): Promise<void> {
  await invokeSafe('confirm_launcher_paint');
}

export async function cancelLauncherResize(): Promise<void> {
  await invokeSafe('cancel_launcher_resize');
}

export async function setLauncherKeepExpanded(keepExpanded: boolean): Promise<void> {
  await invokeSafe('set_launcher_keep_expanded', { keepExpanded });
}

export async function setPanelAppearance(pref: 'system' | 'light' | 'dark'): Promise<void> {
  await invokeSafe('set_panel_appearance', { pref });
}

export async function setWindowGlass(enabled: boolean): Promise<void> {
  await invokeSafe('set_window_glass', { enabled });
}

export async function setDockIconVisible(visible: boolean): Promise<void> {
  await invokeSafe('set_dock_icon_visible', { visible });
}

export async function setTrayIconVisible(visible: boolean): Promise<void> {
  await invokeSafe('set_tray_icon_visible', { visible });
}

export async function appRelaunch(): Promise<void> {
  await invokeSafe('app_relaunch');
}

/**
 * Wipe everything Asyar persists, then quit. The Rust side writes a
 * sentinel into `app_data_dir` and calls `app.exit(0)`; the user must
 * manually relaunch, and the actual wipe runs at the start of that next
 * boot before any DB connection opens.
 *
 * The promise never resolves on the calling page because the process
 * exits — callers should not depend on a return value.
 */
export async function factoryReset(): Promise<void> {
  await invokeSafe('factory_reset');
}

type LauncherResetHandler = () => void;
let launcherResetHandler: LauncherResetHandler | null = null;

/**
 * Register a hook to reset launcher state when opening windows like settings.
 * Inverts the dependency so low-level IPC wrappers never import UI coordinators.
 */
export function registerLauncherResetHook(fn: LauncherResetHandler): void {
  launcherResetHandler = fn;
}

export async function showSettingsWindow(tab?: string, extensionId?: string): Promise<void> {
  await hideWindow();
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const settingsWindow = await WebviewWindow.getByLabel('settings');
  if (settingsWindow) {
    if (tab) {
      // Navigate while still hidden so the window opens on the target page
      // instead of flashing the last one. The settings window is created
      // hidden at startup, so its listener is already registered.
      const { emit } = await import('@tauri-apps/api/event');
      await emit('asyar:navigate-settings-tab', { tab, extensionId: extensionId ?? null });
    }
    await settingsWindow.show();
    await settingsWindow.setFocus();
  }
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowBoundsUpdate {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  windowId?: string;
}

export async function windowGetBounds(windowId?: string): Promise<WindowBounds> {
  return invokeSafe<WindowBounds>('window_management_get_bounds', {
    windowId: windowId ?? null,
  });
}

export async function windowSetBounds(
  update: WindowBoundsUpdate,
  windowId?: string,
): Promise<void> {
  await invokeSafe('window_management_set_bounds', {
    x: update.x ?? null,
    y: update.y ?? null,
    width: update.width ?? null,
    height: update.height ?? null,
    windowId: windowId ?? update.windowId ?? null,
  });
}

export async function windowSetFullscreen(enable: boolean): Promise<void> {
  await invokeSafe('window_management_set_fullscreen', { enable });
}

export async function windowGetMonitors(): Promise<WindowBounds[]> {
  return invokeSafe<WindowBounds[]>('window_management_get_monitors');
}

export async function windowApplyPreset(presetId: string): Promise<void> {
  await invokeSafe('window_management_apply_preset', { presetId });
}

export async function windowListWindows(): Promise<AppWindowInfo[]> {
  return invokeSafe<AppWindowInfo[]>('window_management_list_windows');
}

export async function windowFocusWindow(id: string): Promise<void> {
  await invokeSafe('window_management_focus_window', { id });
}

export async function windowCloseWindow(id: string): Promise<void> {
  await invokeSafe('window_management_close_window', { id });
}

// ── HUD ───────────────────────────────────────────────────────────────────────

export interface HudContent {
  maxWidth: number;
  maxHeight: number;
  title: string;
  spinning: boolean;
  /** Monotonic reveal generation; echo back via hudMarkShown after the
   * content has painted to complete the flash-free reveal (macOS shows
   * the HUD window at alpha 0 until then). */
  revealGen: number;
}

export async function getHudState(): Promise<HudContent | null> {
  return invokeSafe<HudContent | null>('get_hud_state');
}

/** Fit the native window to the painted card and complete the macOS reveal. */
export async function hudMarkShown(
  revealGen: number,
  width: number,
  height: number,
): Promise<void> {
  await invokeSafe('hud_mark_shown', { revealGen, width, height });
}

export async function showHud(args: {
  title: string;
  durationMs: number;
  spinning: boolean;
  anchor?: [number, number] | null;
}): Promise<[number, number] | null> {
  return invokeSafe('show_hud', args);
}

export async function hideHud(): Promise<void> {
  await invokeSafe('hide_hud');
}

export async function hudSetReading(revealGen: number, reading: boolean): Promise<void> {
  await invokeSafe('hud_set_reading', { revealGen, reading });
}

// ── Snap guides ───────────────────────────────────────────────────────────────

export interface SnapGuideState {
  leftX: number;
  rightX: number;
  y: number;
  snappedX: boolean;
  snappedY: boolean;
}

export async function getSnapGuideState(): Promise<SnapGuideState | null> {
  return invokeSafe<SnapGuideState | null>('get_snap_guide_state');
}

export async function showConfetti(): Promise<void> {
  return invokeSafe<void>('show_confetti');
}

// ── Window dragging ───────────────────────────────────────────────────────────
// `data-tauri-drag-region` relies on the native startDragging path, which is
// not dependable for the NSPanel-converted launcher and sticky windows on
// macOS. Rust instead anchors on the window's position at pointerdown and
// applies each screen-space delta as an absolute offset — see
// `src-tauri/src/window_drag.rs`. Callers address a window by its Tauri label.

export async function windowDragStart(label: string): Promise<void> {
  await invokeSafe('window_drag_start', { label });
}

export async function windowDragMove(label: string, dx: number, dy: number): Promise<void> {
  await invokeSafe('window_drag_move', { label, dx, dy });
}

export async function windowDragEnd(label: string): Promise<void> {
  await invokeSafe('window_drag_end', { label });
}

// ── Launcher placement ────────────────────────────────────────────────────────

/** Where the launcher opens. Resolved against the target monitor on every
 * reveal, so a change takes effect on the next summon. */
export async function getLauncherPlacement(): Promise<LauncherPlacement> {
  return invokeSafe<LauncherPlacement>('get_launcher_placement');
}

export async function setLauncherPlacement(placement: LauncherPlacement): Promise<void> {
  await invokeSafe('set_launcher_placement', { placement });
}
