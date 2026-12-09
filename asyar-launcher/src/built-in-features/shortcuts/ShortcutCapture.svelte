<script lang="ts">
  import Modal from '../../components/base/Modal.svelte';
  import { shortcutService } from './shortcutService';
  import { extensionIframeManager } from '../../services/extension/extensionIframeManager.svelte';
  import { shortcutStore } from './shortcutStore.svelte';
  import { ShortcutRecorder, KeyboardHint } from '../../components';
  import { normalizeShortcut } from './shortcutFormatter';
  import { t } from '../../services/i18n';
  import type { CaptureConflict } from '../../lib/useShortcutCapture.svelte';

  let {
    onsave,
    oncancel,
    ondone,
    excludeObjectId = undefined,
  }: {
    onsave?: (detail: { modifier: string; key: string }) => Promise<string | true>;
    oncancel?: () => void;
    ondone?: () => void;
    excludeObjectId?: string;
  } = $props();

  let modifier = $state('');
  let key = $state('');

  async function conflictChecker(shortcut: string): Promise<CaptureConflict | null> {
    const conflict = await shortcutService.isConflict(normalizeShortcut(shortcut), excludeObjectId);
    if (conflict) {
      return { name: conflict.itemName, reassignable: conflict.objectId !== 'launcher' };
    }
    return null;
  }

  async function releaseConflict(shortcut: string): Promise<() => Promise<void>> {
    const released = await shortcutService.releaseShortcut(
      normalizeShortcut(shortcut),
      excludeObjectId,
    );
    return async () => {
      if (released) await shortcutService.restoreShortcut(released);
    };
  }

  function handleCancel() {
    oncancel?.();
  }

  // Prevent the launcher from stealing focus and consuming keystrokes
  $effect(() => {
    shortcutStore.isCapturing = true;
    extensionIframeManager.hasInputFocus = true;
    // Blur the search input so it doesn't consume keystrokes
    (document.activeElement as HTMLElement)?.blur();

    return () => {
      shortcutStore.isCapturing = false;
      extensionIframeManager.hasInputFocus = false;
    };
  });
</script>

<Modal
  isOpen={true}
  title={t('dialogs.shortcut_capture.title')}
  subtitle={t('dialogs.shortcut_capture.subtitle')}
  onEscape={handleCancel}
>
  <div class="capture-recorder">
    <ShortcutRecorder
      bind:modifier
      bind:key
      autoRecord={true}
      {onsave}
      oncancel={handleCancel}
      {ondone}
      {conflictChecker}
      onreassign={releaseConflict}
    />
  </div>

  <div class="hint">
    {t('features.shortcuts.ui.press_pre')}
    <KeyboardHint keys="Esc" />
    {t('features.shortcuts.ui.press_post')}
  </div>
</Modal>

<style>
  .capture-recorder {
    margin-bottom: var(--space-5);
  }

  .hint {
    color: var(--text-tertiary);
    font-size: var(--font-size-sm);
    margin-top: var(--space-6);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
  }
</style>
