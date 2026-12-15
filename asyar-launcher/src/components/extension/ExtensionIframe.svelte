<script lang="ts">
  import { untrack } from 'svelte';
  import { logService as logger } from '../../services/log/logService';
  import { extensionIframeManager } from '../../services/extension/extensionIframeManager.svelte';
  import { viewRegistry } from '../../services/extension/viewRegistry.svelte';
  import { viewManager } from '../../services/extension/viewManager.svelte';
  import type { ExtensionManifest } from 'asyar-sdk/contracts';
  import { collectThemeVariables } from '../../lib/themeVariables';
  import { buildFontFaceCSS } from '../../lib/themeFonts';
  import { feedbackService } from '../../services/feedback/feedbackService.svelte';
  import { showSettingsWindow } from '../../lib/ipc/commands';
  import {
    announceActiveViewShortcuts,
    forgetAnnouncedShortcuts,
  } from '../../services/action/viewShortcutSync.svelte';

  let {
    extensionId,
    manifest,
    view = null,
  }: {
    extensionId: string;
    manifest: ExtensionManifest | null;
    view?: string | null;
  } = $props();

  let iframeElement = $state<HTMLIFrameElement>();
  let fontCSS: Promise<string> | null = null;

  const isWindows = navigator.userAgent.toLowerCase().includes('windows');

  function resolveColorScheme(): 'dark' | 'light' {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === 'dark' || explicit === 'light') return explicit;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  let iframeSrc = $derived.by(() => {
    const base = isWindows
      ? `http://asyar-extension.localhost/${extensionId}/view.html`
      : `asyar-extension://${extensionId}/view.html`;
    const params = new URLSearchParams();
    if (view) {
      params.set('view', view.split('/')[1] || 'DefaultView');
    }
    // Capture the initial resolved color scheme non-reactively so live theme
    // toggles update the iframe via postMessage instead of reloading it.
    params.set(
      'theme',
      untrack(() => resolveColorScheme()),
    );
    return `${base}?${params.toString()}`;
  });

  const LOAD_REVEAL_TIMEOUT_MS = 2000;
  let generationCounter = 0;
  let srcGeneration = $derived.by(() => {
    void iframeSrc;
    return ++generationCounter;
  });
  let loadedGeneration = $state(0);
  let hidden = $derived(loadedGeneration !== srcGeneration);

  function reveal() {
    loadedGeneration = srcGeneration;
  }

  // Fallback so a load that never fires cannot leave a transparent pane.
  $effect(() => {
    void srcGeneration;
    const timer = setTimeout(reveal, LOAD_REVEAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  });

  let mountToken = $derived(viewRegistry.getEntry(extensionId)?.mountToken);

  function handleIframeError() {
    reveal();
    feedbackService.report({
      source: 'extension',
      kind: 'extension_crash',
      severity: 'error',
      retryable: true,
      context: { extensionId, role: 'view' },
      extensionId,
    });
  }

  function handleMessage(event: MessageEvent) {
    if (!iframeElement || event.source !== iframeElement.contentWindow) return;
    const { type, payload } = event.data;
    if (type === 'asyar:feedback:uncaught') {
      feedbackService.report({
        source: 'extension',
        kind:
          payload?.kind === 'iframe_unhandled_rejection'
            ? 'iframe_unhandled_rejection'
            : 'iframe_uncaught',
        severity: 'error',
        retryable: false,
        context: { extensionId, role: 'view' },
        extensionId,
        developerDetail: payload?.developerDetail,
      });
      return;
    }
    if (type === 'asyar:extension:input-focus') {
      extensionIframeManager.hasInputFocus = !!payload?.focused;
      return;
    }
    if (type === 'asyar:extension:keydown') {
      const { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat, isComposing } = payload || {};
      const syntheticEvent = new KeyboardEvent('keydown', {
        key,
        code,
        repeat: !!repeat,
        isComposing: !!isComposing,
        metaKey,
        ctrlKey,
        shiftKey,
        altKey,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(syntheticEvent);
      return;
    }
    if (type === 'asyar:navigate-settings-tab') {
      // An extension may deep-link only to its own settings entry: the target
      // extensionId comes from this iframe, never from the payload.
      if (payload?.tab === 'extensions') void showSettingsWindow('extensions', extensionId);
      return;
    }
    logger.debug(`Received message from iframe (${extensionId}): ${type}`);
  }

  function sendThemeVariables() {
    sendMessage('asyar:theme:variables', {
      ...collectThemeVariables(document.documentElement),
      // Keep the iframe root's CSS color-scheme aligned with the host iframe
      // (without this, Chromium/WebView2 paints an opaque white canvas when
      // the parent is dark and the child defaults to color-scheme: normal).
      'color-scheme': resolveColorScheme(),
      // Read at the iframe: 0px unless its command opted into footerUnderlay.
      '--shell-safe-bottom': iframeElement
        ? getComputedStyle(iframeElement).getPropertyValue('--shell-safe-bottom').trim()
        : '0px',
    });
  }

  async function handleIframeLoad() {
    reveal();
    sendThemeVariables();
    // A fresh load starts with no announced shortcuts: forget what this
    // extension was last sent, then resend the live set if its view is active.
    forgetAnnouncedShortcuts(extensionId);
    announceActiveViewShortcuts();
    const css = await (fontCSS ?? buildFontFaceCSS());
    sendMessage('asyar:theme:fonts', css);
  }

  $effect(() => {
    logger.info(`ExtensionIframe mounted for ${extensionId}`);
    window.addEventListener('message', handleMessage);

    // Warm up the font cache eagerly
    fontCSS = buildFontFaceCSS();

    const observer = new MutationObserver(() => {
      sendThemeVariables();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-footer-style'],
    });

    return () => {
      window.removeEventListener('message', handleMessage);
      observer.disconnect();
      extensionIframeManager.hasInputFocus = false;
    };
  });

  // The footerUnderlay opt-in follows the active view, so resend its --shell-safe-bottom.
  $effect(() => {
    void viewManager.activeView;
    untrack(sendThemeVariables);
  });

  import { getExtensionFrameOrigin } from '../../lib/ipc/extensionOrigin';

  // Keep exported function — accessible via bind:this in Svelte 5
  export function sendMessage(type: string, payload: any) {
    if (iframeElement && iframeElement.contentWindow) {
      iframeElement.contentWindow.postMessage(
        { type, payload },
        getExtensionFrameOrigin(extensionId),
      );
    }
  }
</script>

<iframe
  bind:this={iframeElement}
  data-extension-id={extensionId}
  data-role="view"
  data-mount-token={mountToken != null ? String(mountToken) : undefined}
  src={iframeSrc}
  title="Extension Sandbox - {manifest?.name || extensionId}"
  class="w-full h-full border-none bg-transparent"
  class:opacity-0={hidden}
  inert={hidden}
  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
  onload={handleIframeLoad}
  onerror={handleIframeError}
></iframe>
