import { logService } from '../log/logService';
import { searchStores } from '../search/stores/search.svelte';
import { extensionIframeManager } from './extensionIframeManager.svelte';
import type { ExtensionManifest, Extension } from 'asyar-sdk/contracts';

export interface NavigateToViewOptions {
  /** Override manifest-level `searchable` for this specific stacked view. */
  searchable?: boolean;
}

// Internal state for navigation stack
interface NavigationState {
  viewPath: string;
  searchable: boolean;
  extensionId: string;
  savedSearchQuery?: string;
}

class ViewManagerClass {
  activeView = $state<string | null>(null);
  activeViewSearchable = $state<boolean>(false);
  /** @deprecated Use actionService.registerAction({ ..., primary: true }). Remove in 0.2.0. */
  activeViewPrimaryActionLabel = $state<string | null>(null);
  activeViewSubtitle = $state<string | null>(null);

  // Internal state (NOT $state — not reactive)
  private escapeInterceptors: Array<() => boolean> = [];
  private navigationStack: NavigationState[] = [];
  private initialMainQuery: string | null = null;
  // See withReplacementSemantics(); consumed by the next navigateToView.
  private replacementPending: boolean = false;
  private manifestsMap: Map<string, ExtensionManifest> | null = null;
  private moduleResolver: {
    getModule: (id: string) => unknown | undefined;
    resolveInstance: (module: unknown) => Extension;
  } | null = null;

  setModuleResolver(resolver: {
    getModule: (id: string) => unknown | undefined;
    resolveInstance: (module: unknown) => Extension;
  }): void {
    this.moduleResolver = resolver;
  }

  // Initialize with necessary dependencies from the main manager
  init(manifests: Map<string, ExtensionManifest>): void {
    this.manifestsMap = manifests;
    // Reset internal state on init
    this.navigationStack = [];
    this.initialMainQuery = null;
    this.replacementPending = false;
    this.activeView = null;
    this.activeViewSearchable = false;
    this.moduleResolver = null;
    logService.debug('ViewManager initialized and state reset.');
  }

  /**
   * Run `fn` so the first navigateToView inside it replaces the top of
   * the stack instead of pushing. A global item-hotkey is a fresh entry
   * point: the launched view should sit at the bottom of the stack so
   * escape returns to main, not to whatever the user happened to be in
   * before.
   */
  async withReplacementSemantics<T>(fn: () => Promise<T>): Promise<T> {
    this.replacementPending = true;
    try {
      return await fn();
    } finally {
      this.replacementPending = false;
    }
  }

  hasExtension(extensionId: string): boolean {
    return this.manifestsMap?.has(extensionId) ?? false;
  }

  navigateToView(viewPath: string, options?: NavigateToViewOptions): void {
    logService.info(`[ViewManager] navigateToView called with path: ${viewPath}`);
    if (!this.manifestsMap) {
      logService.error('ViewManager not initialized properly.');
      return;
    }

    // Idempotency guard: if the current top of the stack is already this
    // exact view, skip the push. Many built-in extensions call navigateToView
    // directly in executeCommand AND return { type: 'view' }, causing
    // handleCommandAction to push the same view a second time. Without this
    // guard, each Escape/Backspace pops only one copy, requiring two presses
    // to leave.
    if (
      this.activeView === viewPath &&
      this.navigationStack.length > 0 &&
      this.navigationStack[this.navigationStack.length - 1].viewPath === viewPath &&
      !this.replacementPending
    ) {
      logService.debug(
        `[ViewManager] navigateToView: skipping duplicate push for ${viewPath} (already top of stack)`,
      );
      return;
    }

    const extensionId = viewPath.split('/')[0];
    const manifest = this.manifestsMap.get(extensionId);

    if (!manifest) {
      logService.error(`Cannot navigate: No enabled extension found with ID: ${extensionId}`);
      return;
    }

    // Drill-down after initial hotkey land pushes normally.
    const replace = this.replacementPending;
    this.replacementPending = false;

    if (replace && this.navigationStack.length > 0) {
      // Mutate activeView exactly once (old → new) below, not old→null→new,
      // so the hotkey swap is one reactive update with no main-launcher frame.
      const prevTop = this.navigationStack[this.navigationStack.length - 1];
      this.navigationStack = [];
      this.initialMainQuery = null;
      this.notifyViewDeactivated(prevTop);
    } else if (this.navigationStack.length > 0) {
      // Deactivate the covered parent view symmetrically so list keydown
      // listeners and view actions don't bleed into the pushed child view,
      // and snapshot its view-local search query for goBack() restoration.
      const prevTop = this.navigationStack[this.navigationStack.length - 1];
      prevTop.savedSearchQuery = searchStores.query;
      this.notifyViewDeactivated(prevTop);
    }

    logService.info(`Navigating to view: ${viewPath} for extension: ${manifest.id}`);

    // Capture the main query so escape-to-root can restore it. Hotkey
    // replacement discarded any prior capture above.
    if (this.navigationStack.length === 0) {
      this.initialMainQuery = searchStores.query;
      logService.debug(`First view navigation, saving initial query: "${this.initialMainQuery}"`);
    }

    const newState: NavigationState = {
      viewPath,
      searchable: options?.searchable ?? manifest.searchable ?? false,
      extensionId: manifest.id,
    };
    this.navigationStack.push(newState);

    this.activeView = newState.viewPath;
    this.activeViewSearchable = newState.searchable;

    // Clear search query for the new view
    searchStores.query = '';

    this.notifyViewActivated(newState);
    logService.debug(
      `Navigated to view: ${viewPath}, searchable: ${newState.searchable}. Stack size: ${this.navigationStack.length}`,
    );
  }

  private notifyViewActivated(state: NavigationState): void {
    if (!this.moduleResolver) return;
    const module = this.moduleResolver.getModule(state.extensionId);
    if (!module) return;
    const ext = this.moduleResolver.resolveInstance(module);
    if (typeof ext?.viewActivated !== 'function') return;
    Promise.resolve(ext.viewActivated(state.viewPath)).catch((error) => {
      logService.error(`Error during viewActivated for ${state.extensionId}: ${error}`);
    });
  }

  private notifyViewDeactivated(state: NavigationState): void {
    if (!this.moduleResolver) return;
    const module = this.moduleResolver.getModule(state.extensionId);
    if (!module) return;
    const ext = this.moduleResolver.resolveInstance(module);
    if (typeof ext?.viewDeactivated !== 'function') return;
    Promise.resolve(ext.viewDeactivated(state.viewPath)).catch((error) => {
      logService.error(`Error during viewDeactivated for ${state.extensionId}: ${error}`);
    });
  }

  goBack(): void {
    if (this.navigationStack.length === 0) {
      logService.warn('goBack called but navigation stack is empty.');
      return;
    }

    const closedState = this.navigationStack.pop()!; // Remove the current view state
    extensionIframeManager.hasInputFocus = false;
    logService.debug(
      `Going back from view: ${closedState.viewPath}. Stack size after pop: ${this.navigationStack.length}`,
    );

    if (this.navigationStack.length === 0) {
      // Stack is empty, returning to main application view
      logService.debug(`Navigation stack empty, returning to main view.`);
      this.activeView = null;
      this.activeViewSearchable = false;
      this.activeViewPrimaryActionLabel = null;
      this.activeViewSubtitle = null;

      // Restore the initial main search query
      logService.debug(`Restoring initial main query: "${this.initialMainQuery}"`);
      searchStores.query = this.initialMainQuery ?? '';
      this.initialMainQuery = null; // Clear the saved initial query

      this.notifyViewDeactivated(closedState);
    } else {
      // Stack is not empty, returning to the previous view in the stack
      const newState = this.navigationStack[this.navigationStack.length - 1]; // Get the new top state
      logService.debug(`Returning to previous view: ${newState.viewPath}`);

      this.notifyViewDeactivated(closedState);

      // Update active view stores to reflect the new top state
      this.activeView = newState.viewPath;
      this.activeViewSearchable = newState.searchable;
      searchStores.query = newState.savedSearchQuery ?? '';
      newState.savedSearchQuery = undefined;

      this.notifyViewActivated(newState);
    }
  }

  /**
   * Safely closes any active or stacked views belonging to the given extension.
   * Cleans up listeners and deactivates views without leaving stale views mounted.
   */
  closeViewsForExtension(extensionId: string): void {
    if (this.navigationStack.length === 0) return;

    const remainingStack: NavigationState[] = [];
    const removedStates: NavigationState[] = [];

    for (const state of this.navigationStack) {
      if (state.extensionId === extensionId || state.viewPath.startsWith(`${extensionId}/`)) {
        removedStates.push(state);
      } else {
        remainingStack.push(state);
      }
    }

    if (removedStates.length === 0) return;

    this.navigationStack = remainingStack;
    extensionIframeManager.hasInputFocus = false;

    // Notify deactivated for the removed states (after pruning stack so listeners
    // checking isViewInStack() see the view has left the stack).
    for (const state of removedStates) {
      this.notifyViewDeactivated(state);
    }

    if (this.navigationStack.length === 0) {
      this.activeView = null;
      this.activeViewSearchable = false;
      this.activeViewPrimaryActionLabel = null;
      this.activeViewSubtitle = null;
      searchStores.query = this.initialMainQuery ?? '';
      this.initialMainQuery = null;
    } else {
      const topState = this.navigationStack[this.navigationStack.length - 1];
      this.activeView = topState.viewPath;
      this.activeViewSearchable = topState.searchable;
      this.notifyViewActivated(topState);
    }
  }

  async handleViewSearch(query: string): Promise<void> {
    if (!this.activeView) return;

    if (this.moduleResolver) {
      const extensionId = this.activeView.split('/')[0];
      const module = this.moduleResolver.getModule(extensionId);

      if (module) {
        const extensionInstance = this.moduleResolver.resolveInstance(module);
        if (extensionInstance && typeof extensionInstance.onViewSearch === 'function') {
          try {
            await extensionInstance.onViewSearch(query);
          } catch (error) {
            logService.error(
              `[ViewManager] Error calling onViewSearch for ${extensionId}: ${error}`,
            );
          }
        }
      } else {
        extensionIframeManager.sendViewSearchToExtension(extensionId, query);
      }
      return;
    }
  }

  async handleViewSubmit(query: string): Promise<void> {
    if (!this.activeView) return;

    if (this.moduleResolver) {
      const extensionId = this.activeView.split('/')[0];
      const module = this.moduleResolver.getModule(extensionId);

      if (module) {
        const extensionInstance = this.moduleResolver.resolveInstance(module);
        if (extensionInstance && typeof extensionInstance.onViewSubmit === 'function') {
          try {
            await extensionInstance.onViewSubmit(query);
          } catch (error) {
            logService.error(
              `[ViewManager] Error calling onViewSubmit for ${extensionId}: ${error}`,
            );
          }
          return;
        }
      }

      extensionIframeManager.handleExtensionSubmit(extensionId, query);
      return;
    }
  }

  getActiveView(): string | null {
    return this.activeView;
  }

  isViewActive(): boolean {
    return this.activeView !== null;
  }

  getNavigationStackSize(): number {
    return this.navigationStack.length;
  }

  isViewInStack(viewPath: string): boolean {
    return this.navigationStack.some((state) => state.viewPath === viewPath);
  }

  /**
   * Register a LIFO Escape interceptor (used by open dropdown popovers, inline
   * sub-forms, or the in-shell required-preferences screen) so pressing Escape
   * closes the innermost layer before clearing search or popping the outer view.
   */
  registerEscapeInterceptor(handler: () => boolean): () => void {
    this.escapeInterceptors.push(handler);
    return () => {
      const idx = this.escapeInterceptors.lastIndexOf(handler);
      if (idx !== -1) this.escapeInterceptors.splice(idx, 1);
    };
  }

  tryInterceptEscape(): boolean {
    for (let i = this.escapeInterceptors.length - 1; i >= 0; i--) {
      try {
        if (this.escapeInterceptors[i]()) return true;
      } catch (err) {
        logService.error(`[ViewManager] Escape interceptor failed: ${err}`);
      }
    }
    return false;
  }
}

export const viewManager = new ViewManagerClass();
