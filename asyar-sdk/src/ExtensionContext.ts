import type { Namespace } from './ipc/namespaces';
import type { BaseServiceProxy } from './services/BaseServiceProxy';
import {
  LogServiceProxy,
  ClipboardHistoryServiceProxy,
  ExtensionManagerProxy,
  CommandServiceProxy,
  ActionServiceProxy,
  NetworkServiceProxy,
  SettingsServiceProxy,
  StatusBarServiceProxy,
  EntitlementServiceProxy,
  StorageServiceProxy,
  NotesServiceProxy,
  FeedbackServiceProxy,
  SelectionServiceProxy,
  ShellServiceProxy,
  CacheServiceProxy,
  SearchServiceProxy,
  ApplicationServiceProxy,
} from './services';
import { OAuthServiceProxy } from './services/OAuthServiceProxy';
import { FileManagerServiceProxy } from './services/FileManagerServiceProxy';
import { InteropServiceProxy } from './services/InteropServiceProxy';
import { WindowManagementServiceProxy } from './services/WindowManagementService';
import { PowerServiceProxy } from './services/PowerServiceProxy';
import { MediaServiceProxy } from './services/MediaServiceProxy';
import { CalendarServiceProxy } from './services/CalendarServiceProxy';
import { ShortcutsServiceProxy } from './services/ShortcutsServiceProxy';
import { ScreenServiceProxy } from './services/ScreenServiceProxy';
import { CalculatorServiceProxy } from './services/CalculatorServiceProxy';
import { AiServiceProxy } from './services/AiServiceProxy';
import { McpServiceProxy } from './services/McpServiceProxy';
import { SnippetsServiceProxy } from './services/SnippetsServiceProxy';
import { PortalsServiceProxy } from './services/PortalsServiceProxy';
import { RaycastImportServiceProxy } from './services/RaycastImportServiceProxy';
import { ScriptsServiceProxy } from './services/ScriptsServiceProxy';
import { UsageServiceProxy } from './services/UsageServiceProxy';
import { ExtBuilderServiceProxy } from './services/ExtBuilderServiceProxy';
import { ProcessServiceProxy } from './services/ProcessServiceProxy';
import { SystemEventsServiceProxy } from './services/SystemEventsServiceProxy';
import { TimerServiceProxy } from './services/TimerServiceProxy';
import { ExtensionStateProxy } from './services/ExtensionStateProxy';
import { OnboardingServiceProxy } from './services/OnboardingServiceProxy';
import { BrowserServiceProxy } from './services/BrowserServiceProxy';
import { FilesServiceProxy } from './services/FilesServiceProxy';
import { OpenerServiceProxy } from './services/OpenerServiceProxy';
import { EnvironmentServiceProxy } from './services/EnvironmentServiceProxy';
import { WebPreviewServiceProxy } from './services/WebPreviewServiceProxy';
import { extensionRpc } from './services/ExtensionRpc';

import { PreferencesFacade, type PreferencesSnapshot } from './PreferencesFacade';
export { PreferencesFacade, type PreferencesSnapshot } from './PreferencesFacade';
import { setupFocusTracking } from './lib/focusTracker';
import { setupThemeInjection } from './lib/themeInjector';
export { injectThemeVariables, injectFontFaceCSS } from './lib/themeInjector';

import { ExtensionContextCore } from './ExtensionContextCore';
export { ExtensionContextCore } from './ExtensionContextCore';
export type { ExtensionContextRole } from './ExtensionContextCore';

function buildFullProxyBag(): Partial<Record<Namespace, BaseServiceProxy>> {
  return {
    log: new LogServiceProxy(),
    clipboard: new ClipboardHistoryServiceProxy(),
    extensions: new ExtensionManagerProxy(),
    commands: new CommandServiceProxy(),
    actions: new ActionServiceProxy(),
    network: new NetworkServiceProxy(),
    settings: new SettingsServiceProxy(),
    statusBar: new StatusBarServiceProxy(),
    entitlements: new EntitlementServiceProxy(),
    storage: new StorageServiceProxy(),
    notes: new NotesServiceProxy(),
    feedback: new FeedbackServiceProxy(),
    selection: new SelectionServiceProxy(),
    oauth: new OAuthServiceProxy(),
    shell: new ShellServiceProxy(),
    fs: new FileManagerServiceProxy(),
    interop: new InteropServiceProxy(),
    cache: new CacheServiceProxy(),
    search: new SearchServiceProxy(),
    application: new ApplicationServiceProxy(),
    window: new WindowManagementServiceProxy(),
    opener: new OpenerServiceProxy(),
    power: new PowerServiceProxy(),
    media: new MediaServiceProxy(),
    calendar: new CalendarServiceProxy(),
    shortcuts: new ShortcutsServiceProxy(),
    screen: new ScreenServiceProxy(),
    calculator: new CalculatorServiceProxy(),
    process: new ProcessServiceProxy(),
    systemEvents: new SystemEventsServiceProxy(),
    timers: new TimerServiceProxy(),
    state: new ExtensionStateProxy(),
    onboarding: new OnboardingServiceProxy(),
    browser: new BrowserServiceProxy(),
    files: new FilesServiceProxy(),
    environment: new EnvironmentServiceProxy(),
    ai: new AiServiceProxy(),
    mcp: new McpServiceProxy(),
    snippets: new SnippetsServiceProxy(),
    webPreview: new WebPreviewServiceProxy(),
    portals: new PortalsServiceProxy(),
    raycastImport: new RaycastImportServiceProxy(),
    scripts: new ScriptsServiceProxy(),
    usage: new UsageServiceProxy(),
    extBuilder: new ExtBuilderServiceProxy(),
  };
}

/**
 * Full-surface ExtensionContext. Backs:
 *   - Tier 1 launcher built-in features (type-only reference).
 *   - `asyar-sdk/view` entry point (UI-capable extensions).
 *
 * For worker-context extensions, see `asyar-sdk/worker` — it exports a
 * narrower ExtensionContext without DOM-dependent proxies.
 */
export class ExtensionContext extends ExtensionContextCore {
  constructor() {
    super({ role: 'view', proxies: buildFullProxyBag() });
    setupFocusTracking();
    setupThemeInjection();

    // Auto-report uncaught errors / rejections to host parent (Task 24).
    if (typeof window !== 'undefined' && window.parent !== window) {
      window.addEventListener('error', (e: ErrorEvent) => {
        window.parent.postMessage(
          {
            type: 'asyar:feedback:uncaught',
            payload: {
              kind: 'iframe_uncaught',
              developerDetail: e.error?.stack ?? String(e.message),
            },
          },
          '*',
        );
      });
      window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
        window.parent.postMessage(
          {
            type: 'asyar:feedback:uncaught',
            payload: {
              kind: 'iframe_unhandled_rejection',
              developerDetail: String(e.reason),
            },
          },
          '*',
        );
      });
    }

    // View-side RPC plumbing: install the reply-push listener once per
    // ExtensionContext construction, and wire a `pagehide` handler that
    // drops every pending reply so the next mount sees no zombie state.
    // The view-side ExtensionStateProxy's pagehide auto-unsubscribe is
    // installed alongside so every active subscription is torn down in
    // the same cleanup pass.
    extensionRpc.installViewMessageListener();
    extensionRpc.installViewAutoCleanup();
    const stateProxy = this.proxies.state as ExtensionStateProxy | undefined;
    stateProxy?.installViewAutoUnsubscribe();
  }

  /**
   * View-side RPC entry. Sends a request into this extension's worker and
   * awaits the worker handler's reply. Default 5s timeout, overridable via
   * `opts.timeoutMs`. See `ExtensionRpc.request` for the AbortSignal +
   * stale-reply contract.
   */
  request<TResult = unknown>(
    id: string,
    payload?: unknown,
    opts?: { timeoutMs?: number },
  ): Promise<TResult> {
    return extensionRpc.request(id, payload, opts) as Promise<TResult>;
  }

  protected override notifyRpcIfAvailable(id: string): void {
    extensionRpc.setExtensionId(id);
  }

  /**
   * Hide the Asyar launcher window. Self-scoped UI affordance (no permission
   * required — same class as dismissing via Esc). Fire-and-forget; safe to
   * call from a view after completing a user action.
   */
  hideLauncher(): void {
    if (typeof window !== 'undefined' && window.parent !== window) {
      window.parent.postMessage({ type: 'asyar:window:hide' }, '*');
    }
  }

  protected override notifyBridgeIfAvailable(id: string): void {
    try {
      extensionBridge.registerActiveContext(id, this as any);
    } catch {
      // bridge module not yet available (circular import startup); skip.
    }
  }
}

export type { PreferencesSnapshot as _Unused } from './PreferencesFacade';

// Import at the end to avoid circular dependencies
import { extensionBridge } from './ExtensionBridge';
