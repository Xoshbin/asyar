import type { ExtensionContextCore } from './ExtensionContextCore';
import type { ExtensionContext } from './ExtensionContext';
import type { Extension, ExtensionManifest, ExtensionResult } from './types/ExtensionType';
import type { ExtensionAction, ExtensionActionInput } from './types/ActionType';
import type { CommandHandler } from './types/CommandType';
import { MessageBroker, messageBroker } from './ipc/MessageBroker';
import type { IPCMessage, IPCResponse } from './ipc/MessageBroker';
import { chordFromKeyboardEvent } from './lib/shortcutChord';

// Bridge-internal trace logs route through `console.*` directly, never through
// `LogServiceProxy`. The bridge is a singleton constructed at module load —
// long before any `setExtensionId` call — and worker contexts deliberately
// never identify the bridge (the bridge's preferences listener and key
// forwarder are view-only). Routing trace through the proxy would fire
// `asyar:api:log:debug` postMessages with no extensionId, and the launcher's
// `ExtensionIpcRouter` rejects them as untrusted-frame messages.

// Define the bridge that will be used to communicate between extensions and the base app
/**
 * Build the canonical `act_<extensionId>_<actionId>` key, idempotently: if
 * `actionId` is already prefixed it is returned unchanged, so a caller that
 * passes the full id can't double-prefix it (which would make dispatch — which
 * sends the single full id — miss the handler). Kept in sync with the host's
 * builder in actionService.
 */
function toFullActionId(extensionId: string, actionId: string): string {
  const prefix = `act_${extensionId}_`;
  return actionId.startsWith(prefix) ? actionId : `${prefix}${actionId}`;
}

export class ExtensionBridge {
  private extensionManifests: Map<string, ExtensionManifest> = new Map();
  private extensionImplementations: Map<string, Extension> = new Map();
  private actionRegistry: Map<string, ExtensionAction> = new Map();
  private commandRegistry: Map<string, { handler: CommandHandler; extensionId: string }> =
    new Map();
  private preferences: Map<
    string,
    { extension: Record<string, unknown>; commands: Record<string, Record<string, unknown>> }
  > = new Map();
  private activeContexts: Map<string, ExtensionContextCore> = new Map();
  private broker: MessageBroker;
  /**
   * Physical chords of the action shortcuts that are live in this view right
   * now, as announced by the launcher (`asyar:event:actions:shortcuts`). Only
   * these are forwarded from the iframe; see `installNavigationKeyForwarder`.
   */
  private actionShortcutChords: Set<string> = new Set();
  private enterPrimaryActive = false;

  constructor() {
    this.broker = messageBroker;
    this.setupIPCListeners();
    this.installNavigationKeyForwarder();
    console.debug('[asyar-sdk] ExtensionBridge instance created');
  }

  /**
   * Forward host-reserved keys from inside the iframe back to the host.
   * Iframe keystrokes don't propagate to the parent window natively, so
   * without this the host never sees Escape, Cmd/Ctrl+K, etc. — the
   * launcher's navigation and action-panel become unreachable whenever
   * the iframe has focus.
   *
   * Three classes are forwarded:
   *  - Launcher-reserved modifier combos (Cmd/Ctrl+K, Cmd/Ctrl+,, Cmd/Ctrl+Q)
   *    — unconditional; no conflict with typing.
   *  - Action shortcuts: a chord is forwarded only if the launcher announced it
   *    as bound to a visible action. The launcher owns dispatch (an action's
   *    `shortcut` both shows its hint and binds the key), so the iframe just
   *    has to get the chord across. Such chords always include the platform
   *    modifier (or are a bare F-key), so they never collide with typing and
   *    are forwarded even while a text field has focus. The announcement is
   *    what lets this call `preventDefault` synchronously, which a
   *    forward-everything-and-let-the-host-decide scheme could not.
   *  - Escape and Backspace — only when no text field is focused, so
   *    users can still edit form inputs inside the extension.
   */
  private installNavigationKeyForwarder() {
    if (typeof window === 'undefined') return;
    const isEditableTarget = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName?.toLowerCase();
      return tag === 'input' || tag === 'textarea' || el.isContentEditable;
    };
    const isInteractiveEnterTarget = (event: KeyboardEvent) => {
      if (isEditableTarget()) return true;
      const checkElement = (el: Element | null): boolean => {
        if (!el) return false;
        const tag = el.tagName?.toLowerCase();
        if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) {
          return true;
        }
        return Boolean(
          el.closest?.(
            'button, a[href], select, [role="button"], [role="menuitem"], [role="option"], [role="combobox"], [role="listbox"], [role="tab"]',
          ),
        );
      };
      return checkElement(document.activeElement) || checkElement(event.target as Element | null);
    };
    const forward = (event: KeyboardEvent) => {
      event.preventDefault();
      window.parent.postMessage(
        {
          type: 'asyar:extension:keydown',
          payload: {
            key: event.key,
            code: event.code,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            // The launcher re-dispatches this as a synthetic event; without these
            // it could not ignore a held chord or an IME composition.
            repeat: event.repeat,
            isComposing: event.isComposing,
          },
        },
        '*',
      );
    };
    window.addEventListener('keydown', (event) => {
      const isModifierCombo = event.metaKey || event.ctrlKey;
      const lowerKey = event.key.toLowerCase();
      if (isModifierCombo && (lowerKey === 'k' || lowerKey === ',' || lowerKey === 'q')) {
        forward(event);
        return;
      }
      if (this.actionShortcutChords.size > 0) {
        const chord = chordFromKeyboardEvent(event);
        if (chord && this.actionShortcutChords.has(chord)) {
          forward(event);
          return;
        }
      }
      if (
        this.enterPrimaryActive &&
        event.key === 'Enter' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !isInteractiveEnterTarget(event)
      ) {
        forward(event);
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented) {
        forward(event);
        return;
      }
      if (event.key === 'Backspace' && !isEditableTarget()) {
        forward(event);
      }
    });
  }

  private setupIPCListeners() {
    // The launcher announces the chords of the actions visible in this view
    // (see ExtensionBridge.installNavigationKeyForwarder). Each message is the
    // full current set, so a stale chord stops forwarding as soon as its
    // action disappears.
    this.broker.on('asyar:event:actions:shortcuts', (raw: unknown) => {
      const payload = raw as { chords?: unknown; enterPrimary?: unknown } | undefined;
      this.enterPrimaryActive = payload?.enterPrimary === true;
      const chords = payload?.chords;
      if (!Array.isArray(chords)) return;
      this.actionShortcutChords = new Set(chords.filter((c): c is string => typeof c === 'string'));
    });

    // Listen for events from main app
    this.broker.on('asyar:invoke:command', async (raw: unknown) => {
      const data = raw as IPCMessage<{ commandId: string; args?: Record<string, unknown> }>;
      try {
        const result = await this.executeCommand(data.payload!.commandId, data.payload!.args);
        this.broker.send({
          type: 'asyar:response',
          messageId: data.messageId,
          result,
        } as IPCResponse);
      } catch (err: unknown) {
        this.broker.send({
          type: 'asyar:response',
          messageId: data.messageId,
          error: err instanceof Error ? err.message : String(err),
        } as IPCResponse);
      }
    });

    // The broker routes anything under `asyar:event:*` straight to registered
    // listeners with the payload unwrapped (see MessageBroker.handleMessage).
    // That's why the message type uses the `:event:` namespace here instead
    // of a plain `asyar:preferences:set-all` — a non-event message would be
    // filtered out and the listener would silently never fire.
    this.broker.on('asyar:event:preferences:set-all', (raw: unknown) => {
      const payload = raw as {
        extension?: Record<string, unknown>;
        commands?: Record<string, Record<string, unknown>>;
      };
      const bundle = {
        extension: payload?.extension ?? {},
        commands: payload?.commands ?? {},
      };
      // Iterate `activeContexts`, not `extensionManifests`. Tier 2 iframes
      // bootstrap via `new ExtensionContext()` directly — they never call
      // `bridge.registerManifest`, so `extensionManifests` is empty. But
      // `activeContexts` is populated by the self-register path in
      // `ExtensionContext.setExtensionId`, so that's where the live
      // contexts live in both Tier 1 and Tier 2.
      //
      // Also store the bundle in `this.preferences` so any context that
      // registers AFTER this message arrives can pick it up via the
      // stash-and-drain path in `registerActiveContext`.
      for (const [id, context] of this.activeContexts) {
        this.preferences.set(id, bundle);
        context.setPreferences(bundle);
      }

      // Race guard: if the reply arrived before any context registered
      // (the iframe posts `asyar:extension:loaded` asynchronously), stash
      // under a sentinel key. The next `registerActiveContext` call will
      // drain it into the real extension id.
      if (this.activeContexts.size === 0) {
        this.preferences.set('__pending__', bundle);
      }
    });

    // Listen for search requests from the host
    const scope =
      typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : null;
    if (scope) {
      const postToHost = (message: unknown) => {
        if (typeof window !== 'undefined') window.parent.postMessage(message, '*');
        else (self as unknown as { postMessage(message: unknown): void }).postMessage(message);
      };
      scope.addEventListener('message', async (event: MessageEvent) => {
        if (typeof window !== 'undefined' && event.source !== window.parent) return;
        const data = event.data;
        if (!data || typeof data !== 'object') return;

        // Handle action execution (moved from constructor)
        if (data.type === 'asyar:action:execute') {
          const actionId = data.payload?.actionId;
          if (actionId) {
            const action = this.actionRegistry.get(actionId);
            if (action?.execute) {
              const actionPayload = data.payload?.actionPayload;
              Promise.resolve(action.execute(actionPayload)).catch((err: Error) =>
                console.error('[asyar-sdk] action execute failed:', err),
              );
            }
          }
          return;
        }

        // Handle scheduled/direct command execution from host
        if (data.type === 'asyar:command:execute') {
          const { commandId, args } = data.payload;
          // Each Tier 2 iframe has exactly one extension
          for (const extension of this.extensionImplementations.values()) {
            if (typeof extension.executeCommand === 'function') {
              Promise.resolve(extension.executeCommand(commandId, args)).catch((err: Error) =>
                console.error('[asyar-sdk] command execute failed:', err),
              );
            }
          }
          return;
        }

        // Handle search requests (existing logic)
        if (data.type !== 'asyar:search:request') return;

        const { messageId, payload } = data;
        const query = payload?.query ?? '';

        try {
          // Call the extension's search() method if it exists
          let results: Omit<ExtensionResult, 'action'>[] = [];
          for (const extension of this.extensionImplementations.values()) {
            if (extension.search) {
              const extResults = (await extension.search(query)) ?? [];
              results = [
                ...results,
                ...extResults.map((r) => ({
                  id: r.id,
                  title: r.title,
                  subtitle: r.subtitle,
                  score: r.score ?? 0.5,
                  icon: r.icon,
                  type: r.type,
                  style: r.style,
                  viewPath: r.viewPath,
                  actionId: r.actionId,
                  actionPayload: r.actionPayload,
                  primaryActionLabel: r.primaryActionLabel,
                  actions: r.actions,
                  priority: r.priority,
                  // Do NOT send `action` — functions can't be serialized via postMessage
                })),
              ];
            }
          }

          // Send results back to host
          postToHost({
            type: 'asyar:search:response',
            messageId,
            result: results,
          });
        } catch (error: unknown) {
          postToHost({
            type: 'asyar:search:response',
            messageId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    }
  }

  // Register a service implementation from the base app
  registerService(serviceType: string, _implementation: unknown): void {
    // Deprecated in new architecture, services are proxied
    console.warn(
      `[asyar-sdk] registerService is deprecated. Service ${serviceType} is now proxied.`,
    );
  }

  // Component proxying has been removed in the new architecture.
  // Extensions should bundle their own components.

  // Register an action from an extension
  registerAction(extensionId: string, action: ExtensionActionInput): void {
    const actionId = action.id;
    this.actionRegistry.set(actionId, {
      ...action,
      id: actionId,
      extensionId,
    });
    console.debug(`[asyar-sdk] Registered action: ${actionId}`);
  }

  // Unregister an action
  unregisterAction(actionId: string): void {
    this.actionRegistry.delete(actionId);
  }

  // Get all registered actions
  getActions(): ExtensionAction[] {
    return Array.from(this.actionRegistry.values());
  }

  /**
   * Register a handler for a notification action or search-result action.
   * Stores the handler locally in the actionRegistry so the
   * asyar:action:execute message from the host can find it.
   * No IPC message sent — the handler is stored locally and dispatched on asyar:action:execute.
   */
  registerActionHandler(
    extensionId: string,
    actionId: string,
    handler: (payload?: unknown) => Promise<void> | void,
  ): void {
    const fullActionId = toFullActionId(extensionId, actionId);
    this.actionRegistry.set(fullActionId, {
      id: fullActionId,
      title: actionId,
      extensionId,
      execute: handler,
    });
    console.debug(`[asyar-sdk] Registered action handler: ${fullActionId}`);
  }

  /**
   * Register a live `ExtensionContext` with the bridge as the active
   * context for an extension id. This is what lets the
   * `asyar:event:preferences:set-all` listener find the context and
   * call `setPreferences` on it.
   *
   * Tier 2 iframes that bootstrap by creating their own
   * `ExtensionContext` (instead of going through the bridge's
   * `initializeExtensions()` path) must call this so they show up in
   * `activeContexts`. Otherwise the preferences bundle arrives at the
   * bridge but never reaches the live context — it only lands in the
   * `this.preferences` map which is consulted by `initializeExtensions`.
   *
   * Called from `ExtensionContext.setExtensionId`, so Tier 2 iframes get
   * this for free as long as they call `setExtensionId(id)` during boot.
   */
  registerActiveContext(extensionId: string, context: ExtensionContextCore): void {
    this.activeContexts.set(extensionId, context);
    // If we've already received a preferences bundle for this extension
    // (e.g. boot reply arrived before the context was registered, or a
    // live update landed earlier), deliver it now so the late-joining
    // context sees the latest snapshot immediately. The `__pending__`
    // sentinel key is used when the message arrives before any context
    // is registered — we move it to the real id and clear the sentinel.
    const existing = this.preferences.get(extensionId) ?? this.preferences.get('__pending__');
    if (existing) {
      context.setPreferences(existing);
      this.preferences.set(extensionId, existing);
      this.preferences.delete('__pending__');
    }
  }

  /**
   * Store a preference bundle (extension-level + command-level) for an
   * extension. Called by the host-side ExtensionLoader before the extension
   * is initialized, so that `initializeExtensions` can hand it to the new
   * ExtensionContext as a frozen snapshot.
   */
  setPreferences(
    extensionId: string,
    bundle: {
      extension: Record<string, unknown>;
      commands: Record<string, Record<string, unknown>>;
    },
  ): void {
    this.preferences.set(extensionId, bundle);
  }

  // Register an extension manifest
  registerManifest(manifest: ExtensionManifest | Record<string, unknown>): void {
    const id = typeof manifest.id === 'string' ? manifest.id : '';
    if (!id) {
      throw new Error('[asyar-sdk] Cannot register manifest: missing or invalid "id"');
    }
    const normalized = manifest as ExtensionManifest;
    this.extensionManifests.set(id, normalized);
    console.debug(
      `[asyar-sdk] Registered extension manifest: ${id} (${normalized.name ?? ''} v${normalized.version ?? ''})`,
    );
  }

  // Register extension implementation
  registerExtensionImplementation(id: string, extension: Extension): void {
    if (!this.extensionManifests.has(id)) {
      console.error(
        `[asyar-sdk] Cannot register extension implementation: Manifest for ${id} not found`,
      );
      return;
    }

    this.extensionImplementations.set(id, extension);
    console.debug(`[asyar-sdk] Registered extension implementation for: ${id}`);
  }

  // Initialize all registered extensions
  async initializeExtensions(): Promise<void> {
    for (const [id, extension] of this.extensionImplementations.entries()) {
      const manifest = this.extensionManifests.get(id);
      if (!manifest) {
        console.error(`[asyar-sdk] Cannot initialize extension: Manifest for ${id} not found`);
        continue;
      }

      console.debug(`[asyar-sdk] Initializing extension: ${manifest.id} (${manifest.name})`);
      // Dynamic import keeps ExtensionContext (and the full proxy bag it
      // pulls in) off the worker entry's static import graph. Worker
      // extensions that never call initializeExtensions() do not load
      // this module at runtime — preserves the worker bundle-size budget.
      const { ExtensionContext } =
        typeof window === 'undefined'
          ? await import('./worker')
          : await import('./ExtensionContext');
      const context = new ExtensionContext();
      // `setExtensionId` self-registers the context with the bridge and
      // drains any stashed preferences bundle (either under `manifest.id`
      // or the `__pending__` sentinel). No need to set `activeContexts`
      // or call `setPreferences` directly here — it already happened.
      context.setExtensionId(manifest.id);
      try {
        await extension.initialize?.(context as unknown as ExtensionContext);
      } catch (error) {
        console.error(`[asyar-sdk] Failed to initialize extension ${manifest.id}: ${error}`);
      }
    }
  }

  // Activate all registered extensions
  async activateExtensions(): Promise<void> {
    for (const [id, extension] of this.extensionImplementations.entries()) {
      const manifest = this.extensionManifests.get(id);
      if (!manifest) continue;

      console.debug(`[asyar-sdk] Activating extension: ${manifest.id}`);
      try {
        await extension.activate?.();
      } catch (error) {
        console.error(`[asyar-sdk] Failed to activate extension ${manifest.id}: ${error}`);
      }
    }
  }

  // Deactivate all registered extensions. Each deactivate() is time-boxed —
  // the host awaits this call in its unload/reload pipeline, so one
  // extension that never settles would wedge every extension reload.
  // Returns the ids that failed or timed out so the host can log them.
  async deactivateExtensions(): Promise<string[]> {
    const failed: string[] = [];
    for (const [id, extension] of this.extensionImplementations.entries()) {
      const manifest = this.extensionManifests.get(id);
      if (!manifest) continue;

      console.debug(`[asyar-sdk] Deactivating extension: ${manifest.id}`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve(extension.deactivate?.()),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('deactivate() timed out after 5000ms')),
              5000,
            );
          }),
        ]);
      } catch (error) {
        console.error(`[asyar-sdk] Failed to deactivate extension ${manifest.id}: ${error}`);
        failed.push(manifest.id);
      } finally {
        clearTimeout(timer);
      }
    }
    return failed;
  }

  // Get all registered extension manifests
  getManifests(): ExtensionManifest[] {
    return Array.from(this.extensionManifests.values());
  }

  // Get manifest by extension ID
  getManifest(id: string): ExtensionManifest | undefined {
    return this.extensionManifests.get(id);
  }

  // Get extension implementation by ID
  getExtensionImplementation(id: string): Extension | undefined {
    return this.extensionImplementations.get(id);
  }

  // Register a command from an extension
  registerCommand(commandId: string, handler: CommandHandler, extensionId: string): void {
    this.commandRegistry.set(commandId, { handler, extensionId });
    console.debug(`[asyar-sdk] Registered command: ${commandId}`);
  }

  // Unregister a command
  unregisterCommand(commandId: string): void {
    this.commandRegistry.delete(commandId);
  }

  // Execute a command
  async executeCommand(commandId: string, args?: Record<string, unknown>): Promise<unknown> {
    const command = this.commandRegistry.get(commandId);
    if (!command) {
      throw new Error(`Command not found: ${commandId}`);
    }
    return command.handler.execute(args);
  }

  // Get all registered commands
  getCommands(): string[] {
    return Array.from(this.commandRegistry.keys());
  }

  // Get commands for a specific extension
  getCommandsForExtension(extensionId: string): string[] {
    return Array.from(this.commandRegistry.entries())
      .filter(([_, value]) => value.extensionId === extensionId)
      .map(([key, _]) => key);
  }

  /**
   * Clears all registered manifests, implementations, commands, active contexts, and preferences.
   * Called on unload to ensure no stale extension state persists across reloads.
   */
  clear(): void {
    this.extensionManifests.clear();
    this.extensionImplementations.clear();
    this.commandRegistry.clear();
    this.activeContexts.clear();
    this.preferences.clear();
  }
}

export const extensionBridge = new ExtensionBridge();
