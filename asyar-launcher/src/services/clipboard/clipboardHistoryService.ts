import {
  readText,
  readHTML,
  readImage,
  readFiles,
  readRTF,
  writeText,
  writeHTML,
  writeImage,
  writeRTF,
  writeFiles,
  hasText,
  hasHTML,
  hasImage,
  hasRTF,
  hasFiles,
  startListening,
  stopListening,
  onClipboardChange,
  type ReadClipboard,
} from 'tauri-plugin-clipboard-x-api';
import { platform } from '@tauri-apps/plugin-os';
import { readFile } from '@tauri-apps/plugin-fs';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { clipboardAdoptImage, clipboardForgetImage } from '../../lib/ipc/clipboardCacheCommands';
import * as commands from '../../lib/ipc/commands';
import type {
  ClipboardDeleteResult,
  ClipboardClearResult,
  CaptureSubscriptionResult,
} from '../../lib/ipc/commands';
import { getFrontmostApplication } from '../../lib/ipc/applicationCommands';
import { clipboardStripHtml, clipboardStripRtf } from '../../lib/ipc/clipboardCommands';
import { v4 as uuidv4 } from 'uuid';
import { feedbackService } from '../feedback/feedbackService.svelte';
import { clipboardHistoryStore } from './stores/clipboardHistoryStore.svelte';
import { clipboardPrivacyService } from '../privacy/clipboardPrivacyService.svelte';
import { secretRedactionService } from '../privacy/secretRedactionService.svelte';
import { logService } from '../log/logService';
import { searchService } from '../search/SearchService';
import {
  ClipboardItemType,
  stripRtf,
  type ClipboardCursor,
  type ClipboardFilter,
  type ClipboardHistoryItem,
  type ClipboardInitialPage,
  type ClipboardMergeCopyResult,
  type ClipboardMergePasteResult,
  type ClipboardOlderPage,
  type ClipboardSearchResult,
  type IClipboardHistoryService,
  type ClipboardSourceApp,
  type SourceAppSummary,
} from 'asyar-sdk/contracts';

/**
 * Service for managing clipboard history
 */
export class ClipboardHistoryService implements IClipboardHistoryService {
  private unlistenClipboard: (() => void) | null = null;
  private unlistenCaptureState: UnlistenFn | null = null;
  private isAndroid: boolean = false;
  private pollingInterval: number | null = null;
  private isMonitoring: boolean = false;
  private initialized: boolean = false;
  private monitoringTransition: Promise<void> = Promise.resolve();

  /**
   * Gives this history item sole ownership of its image file.
   *
   * The clipboard plugin writes every copied image to its own directory
   * keyed by a hash of the pixel bytes, so two rows holding the same image
   * share one file and deleting either would break the other. Rust moves it
   * to `$APPDATA/clipboard_cache/<id>.png` — a rename, so it costs nothing
   * and leaves one file on disk rather than two. The plugin simply
   * re-encodes on the next identical copy; it only skips writing while its
   * hash path still exists.
   *
   * Returns the plugin's original path unchanged when the move fails. That
   * path stays readable, so the preview keeps working — it just goes back to
   * being shared, exactly as every row captured before this existed.
   */
  private async adoptImage(id: string, sourcePath: string): Promise<string> {
    return clipboardAdoptImage(id, sourcePath).catch(() => sourcePath);
  }

  private async deleteImageFromCache(path: string): Promise<void> {
    await clipboardForgetImage(path);
  }

  /**
   * Initialize the clipboard history service
   */
  public async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    logService.debug('Initializing ClipboardHistoryService');
    await clipboardHistoryStore.loadInitial(100);

    try {
      const currentPlatform = await platform();
      this.isAndroid = currentPlatform === 'android';
      if (this.isAndroid) {
        logService.info('Running on Android — clipboard monitoring limited to text only');
      }
    } catch {
      this.isAndroid = false;
    }

    if (!this.unlistenCaptureState) {
      try {
        this.unlistenCaptureState = await listen<CaptureSubscriptionResult>(
          'asyar:clipboard:capture-state-changed',
          async (event) => {
            if (event.payload.transition === 'start') {
              await this.startMonitoring();
            } else if (event.payload.transition === 'stop') {
              await this.stopMonitoring();
            }
          },
        );
      } catch (err) {
        logService.warn(`Failed to listen to capture state events: ${err}`);
      }
    }

    logService.debug('ClipboardHistoryService initialized');
  }

  /**
   * Subscribe a named consumer to clipboard capture.
   * Host-owned Rust ClipboardCaptureManager handles authorization, deduplication,
   * and decides whether to transition monitoring to 'start'.
   */
  public async subscribeCapture(callerId: string = 'clipboard-history'): Promise<void> {
    await this.initialize();
    const res = await commands.clipboardCaptureSubscribe(callerId);
    if (res.transition === 'start') {
      try {
        await this.startMonitoring();
      } catch (err) {
        // If native startup fails, do not retain an active consumer record in Rust
        try {
          await commands.clipboardCaptureForceRemove(callerId);
        } catch {
          // ignore secondary cleanup error
        }
        throw err;
      }
    }
  }

  /**
   * Unsubscribe a named consumer from clipboard capture.
   * If this was the last consumer, Rust transitions monitoring to 'stop'
   * and native monitoring is stopped.
   */
  public async unsubscribeCapture(callerId: string = 'clipboard-history'): Promise<void> {
    const res = await commands.clipboardCaptureUnsubscribe(callerId);
    if (res.transition === 'stop') {
      await this.stopMonitoring();
    }
  }

  /**
   * Force remove a consumer when an extension is disabled, uninstalled,
   * or has consent revoked.
   */
  public async forceRemoveConsumer(extensionId: string): Promise<void> {
    try {
      const res = await commands.clipboardCaptureForceRemove(extensionId);
      if (res.transition === 'stop') {
        await this.stopMonitoring();
      }
    } catch (err) {
      logService.warn(`Failed to force-remove clipboard capture consumer ${extensionId}: ${err}`);
    }
  }

  /**
   * Start monitoring clipboard for changes
   */
  public async startMonitoring(): Promise<void> {
    const run = async () => this.startMonitoringNow();
    this.monitoringTransition = this.monitoringTransition.then(run, run);
    return this.monitoringTransition;
  }

  private async startMonitoringNow(): Promise<void> {
    if (this.isMonitoring || this.unlistenClipboard || this.pollingInterval) return;

    try {
      const currentPlatform = await platform();
      this.isAndroid = currentPlatform === 'android';
      if (this.isAndroid) {
        logService.info('Running on Android — clipboard monitoring limited to text only');
      }
    } catch {
      this.isAndroid = false;
    }

    if (this.isAndroid) {
      // Android: fall back to polling with text-only capture
      this.isMonitoring = true;
      this.pollingInterval = setInterval(async () => {
        if (!this.isMonitoring) return;
        await this.captureCurrentClipboardForAndroid();
      }, 1000) as unknown as number;
      logService.debug('Started clipboard monitoring (Android polling)');
      return;
    }

    // Desktop: event-driven monitoring
    await startListening();
    this.unlistenClipboard = await onClipboardChange(async (result: ReadClipboard) => {
      if (!this.isMonitoring) return;
      await this.handleClipboardChange(result);
    });
    this.isMonitoring = true;

    logService.debug('Started clipboard monitoring (event-driven)');
  }

  /**
   * Android-specific clipboard capture (text only via polling)
   */
  private async captureCurrentClipboardForAndroid(): Promise<void> {
    try {
      const hasTextContent = await hasText();
      if (hasTextContent) {
        const text = await readText();
        if (text) {
          await this.captureTextContent(text);
        }
      }
    } catch (error) {
      logService.error(`Android clipboard capture error: ${error}`);
    }
  }

  /**
   * Stop monitoring clipboard
   */
  public async stopMonitoring(): Promise<void> {
    // Close the persistence gate immediately, even while an in-flight start
    // transition is finishing. Native teardown itself remains serialized.
    this.isMonitoring = false; // Synchronous fail-closed gate

    const run = async () => this.stopMonitoringNow();
    this.monitoringTransition = this.monitoringTransition.then(run, run);
    return this.monitoringTransition;
  }

  private async stopMonitoringNow(): Promise<void> {
    this.isMonitoring = false;

    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
    this.unlistenClipboard?.();
    this.unlistenClipboard = null;

    if (!this.isAndroid) {
      try {
        await stopListening();
      } catch {
        /* may not be listening */
      }
    }
    logService.debug('Stopped clipboard monitoring');
  }

  private async captureSourceApp(): Promise<ClipboardSourceApp | undefined> {
    try {
      const frontmost = await getFrontmostApplication();
      if (!frontmost?.name) return undefined;
      return {
        name: frontmost.name,
        bundleId: frontmost.bundleId ?? undefined,
        path: frontmost.path ?? undefined,
        windowTitle: frontmost.windowTitle ?? undefined,
      };
    } catch {
      // Source attribution is best-effort and must not drop the capture.
      return undefined;
    }
  }

  /**
   * Handle clipboard changes from the event listener
   */
  private async handleClipboardChange(result: ReadClipboard): Promise<void> {
    if (!this.isMonitoring) {
      logService.debug('Clipboard change dropped: monitoring is stopped');
      return;
    }
    const sourceApp = await this.captureSourceApp();

    // Capture-time privacy gate: drop items the OS or source app has marked
    // private (NSPasteboard transient/concealed/auto-generated, Windows
    // CanIncludeInClipboardHistory=0, source-app denylist). Items rejected
    // here never reach SQLite, so they cannot leak via local theft, the
    // diagnostics channel, or cloud sync. Fail-open on classifier outage so
    // a temporary host error does not break clipboard capture entirely —
    // the OS-flag protection still applies on the next correctly-classified
    // copy.
    const classification = await clipboardPrivacyService.classify(sourceApp?.bundleId ?? null);
    if (classification?.skip) {
      logService.debug(`Clipboard capture skipped: ${classification.reason.kind}`);
      return;
    }

    try {
      if (result.files?.value?.length) {
        await this.captureFileContent(result.files, sourceApp);
      } else if (result.image?.value) {
        await this.captureImageContent(result.image, sourceApp);
      } else if (result.html?.value) {
        await this.captureHtmlContent(result.html.value, sourceApp);
      } else if (result.rtf?.value) {
        await this.captureRtfContent(result.rtf.value, sourceApp);
      } else if (result.text?.value) {
        await this.captureTextContent(result.text.value, sourceApp);
      }
    } catch (error) {
      logService.error(`Error handling clipboard change: ${error}`);
    }
  }

  /**
   * Capture text content from clipboard
   */
  private async captureTextContent(text: string, sourceApp?: ClipboardSourceApp): Promise<void> {
    try {
      if (!this.isMonitoring || !text) return;

      const redaction = await secretRedactionService.redactIfEnabled('clipboard', text);
      if (!this.isMonitoring) return;
      // Rust encrypts content and preview before inserting the row into SQLite.
      const redactedKinds = redaction?.kinds.length ? redaction.kinds : undefined;

      const item: ClipboardHistoryItem = {
        id: uuidv4(),
        type: ClipboardItemType.Text,
        content: text,
        preview: this.createPreview(
          redactedKinds ? '[Encrypted secret]' : text,
          ClipboardItemType.Text,
        ),
        createdAt: Date.now(),
        favorite: false,
        sourceApp,
        redactedKinds,
      };

      if (!this.isMonitoring) return;
      await clipboardHistoryStore.addHistoryItem(item);
    } catch (error) {
      logService.error(`Error capturing text content: ${error}`);
    }
  }

  /**
   * Capture HTML content from clipboard
   */
  private async captureHtmlContent(html: string, sourceApp?: ClipboardSourceApp): Promise<void> {
    try {
      if (!this.isMonitoring || !html) return;

      const redaction = await secretRedactionService.redactIfEnabled('clipboard', html);
      if (!this.isMonitoring) return;
      const redactedKinds = redaction?.kinds.length ? redaction.kinds : undefined;

      const item: ClipboardHistoryItem = {
        id: uuidv4(),
        type: ClipboardItemType.Html,
        content: html,
        preview: this.createPreview(
          redactedKinds ? '[Encrypted secret]' : html,
          ClipboardItemType.Html,
        ),
        createdAt: Date.now(),
        favorite: false,
        sourceApp,
        redactedKinds,
      };

      if (!this.isMonitoring) return;
      await clipboardHistoryStore.addHistoryItem(item);
    } catch (error) {
      logService.error(`Error capturing HTML content: ${error}`);
    }
  }

  /**
   * Capture image content from clipboard
   */
  private async captureImageContent(
    imageData: { value: string; width: number; height: number },
    sourceApp?: ClipboardSourceApp,
  ): Promise<void> {
    try {
      if (!this.isMonitoring || !imageData?.value) return;

      const imageId = uuidv4();
      // Falls back to the plugin's own path when the move fails; either way
      // the row records where its image actually is.
      const storedPath = await this.adoptImage(imageId, imageData.value);
      if (!this.isMonitoring) return;

      const item: ClipboardHistoryItem = {
        id: imageId,
        type: ClipboardItemType.Image,
        content: storedPath,
        preview: `Image: ${imageData.width}×${imageData.height}`,
        createdAt: Date.now(),
        favorite: false,
        metadata: {
          width: imageData.width,
          height: imageData.height,
        },
        sourceApp,
      };

      if (!this.isMonitoring) return;
      await clipboardHistoryStore.addHistoryItem(item);
    } catch (error) {
      logService.error(`Error capturing image content: ${error}`);
    }
  }

  /**
   * Capture RTF content from clipboard
   */
  private async captureRtfContent(rtf: string, sourceApp?: ClipboardSourceApp): Promise<void> {
    try {
      if (!this.isMonitoring || !rtf) return;

      const redaction = await secretRedactionService.redactIfEnabled('clipboard', rtf);
      if (!this.isMonitoring) return;
      const redactedKinds = redaction?.kinds.length ? redaction.kinds : undefined;

      const item: ClipboardHistoryItem = {
        id: uuidv4(),
        type: ClipboardItemType.Rtf,
        content: rtf,
        preview: this.truncateText(redactedKinds ? '[Encrypted secret]' : stripRtf(rtf)),
        createdAt: Date.now(),
        favorite: false,
        sourceApp,
        redactedKinds,
      };

      if (!this.isMonitoring) return;
      await clipboardHistoryStore.addHistoryItem(item);
    } catch (error) {
      logService.error(`Error capturing RTF content: ${error}`);
    }
  }

  /**
   * Capture file paths from clipboard
   */
  private async captureFileContent(
    fileData: { value: string[]; count: number },
    sourceApp?: ClipboardSourceApp,
  ): Promise<void> {
    try {
      if (!this.isMonitoring || !fileData?.value?.length) return;

      const contentStr = JSON.stringify(fileData.value);

      const fileNames = fileData.value.map((p) => {
        const parts = p.replace(/\\/g, '/').split('/');
        return parts[parts.length - 1] || p;
      });

      // `fileData.count` is the plugin's *byte size* of the copied files
      // (readClipboard fills it from `readFiles().size`), not how many there
      // are — using it as the count rendered a single copied screenshot as
      // "288263 files". The paths array is the only source for the count.
      const fileCount = fileData.value.length;

      const item: ClipboardHistoryItem = {
        id: uuidv4(),
        type: ClipboardItemType.Files,
        content: contentStr,
        preview: `${fileCount} file${fileCount !== 1 ? 's' : ''}: ${fileNames.join(', ')}`,
        createdAt: Date.now(),
        favorite: false,
        metadata: {
          fileCount,
          fileNames,
          sizeBytes: fileData.count,
        },
        sourceApp,
      };

      await clipboardHistoryStore.addHistoryItem(item);
    } catch (error) {
      logService.error(`Error capturing file content: ${error}`);
    }
  }

  /**
   * Create a preview of clipboard content
   */
  private createPreview(content: string, type: ClipboardItemType): string {
    if (!content) return 'No preview available';

    if (type === ClipboardItemType.Html) {
      const div = document.createElement('div');
      div.innerHTML = content;
      const text = div.textContent || div.innerText || '';
      return this.truncateText(text);
    } else if (type === ClipboardItemType.Text) {
      return this.truncateText(content);
    }

    return 'No preview available';
  }

  /**
   * Truncate text for preview
   */
  private truncateText(text: string, maxLength = 100): string {
    return text.length > maxLength ? text.substring(0, maxLength) + '...' : text;
  }

  /**
   * Format clipboard item for display
   */
  public formatClipboardItem(item: ClipboardHistoryItem): string {
    if (item.type === ClipboardItemType.Image) {
      return `Image captured on ${new Date(item.createdAt).toLocaleString()}`;
    }

    if (item.type === ClipboardItemType.Files) {
      try {
        const paths: string[] = JSON.parse(item.content || '[]');
        return `${paths.length} file${paths.length !== 1 ? 's' : ''} copied`;
      } catch {
        return 'Files copied';
      }
    }

    if (!item.content) return '';
    return this.truncateText(item.content);
  }

  /**
   * macOS silently drops synthetic Cmd+V unless Accessibility is granted.
   * Check first before touching the clipboard or hiding the window.
   */
  private async ensureAccessibilityForPaste(customMessage?: string): Promise<boolean> {
    if (await commands.checkAccessibilityPermission()) {
      return true;
    }
    await commands.openAccessibilityPreferences();
    void feedbackService.report({
      source: 'frontend',
      kind: 'manual',
      severity: 'warning',
      retryable: false,
      context: {
        message:
          customMessage ??
          'Asyar needs macOS Accessibility permission to paste. Enable Asyar under ' +
            'System Settings → Privacy & Security → Accessibility, then try again.',
      },
    });
    return false;
  }

  /**
   * Write item back to clipboard and simulate paste
   */
  public async pasteItem(item: ClipboardHistoryItem): Promise<void> {
    try {
      if (!(await this.ensureAccessibilityForPaste())) {
        return;
      }

      // Hide the app window before writing to clipboard
      await this.hideWindow();

      // Write content to clipboard
      await this.writeToClipboard(item);

      // Simulate paste operation
      await this.simulatePaste();
    } catch (error) {
      logService.error(`Failed to paste clipboard item: ${error}`);
      throw error;
    }
  }

  /**
   * Hide the application window
   */
  public async hideWindow(): Promise<void> {
    try {
      await searchService.saveIndex();
      await commands.hideWindow();
    } catch (error) {
      logService.error(`Failed to hide window: ${error}`);
    }
  }

  /**
   * Simulate paste operation using system keyboard shortcut
   */
  public async simulatePaste(): Promise<boolean> {
    try {
      await commands.simulatePaste();
      return true;
    } catch (error) {
      logService.error(`Failed to simulate paste: ${error}`);
      return false;
    }
  }

  /**
   * Strip HTML tags/entities, returning plain text. Backed by the same Rust
   * command used internally for the Android plaintext fallback — also
   * exposed to Tier 2 extensions via the SDK's `clipboard` proxy.
   */
  public async stripHtml(html: string): Promise<string> {
    return clipboardStripHtml(html);
  }

  /**
   * Strip RTF control words/markup, returning plain text. Backed by the same
   * Rust command used internally for `writeRtfContent` — also exposed to
   * Tier 2 extensions via the SDK's `clipboard` proxy.
   */
  public async stripRtf(rtf: string): Promise<string> {
    return clipboardStripRtf(rtf);
  }

  /**
   * Write item to system clipboard based on type
   */
  public async writeToClipboard(item: ClipboardHistoryItem): Promise<void> {
    if (!item.content) {
      throw new Error('Cannot paste item with empty content');
    }

    if (
      this.isAndroid &&
      (item.type === ClipboardItemType.Html || item.type === ClipboardItemType.Rtf)
    ) {
      // Android: write as plain text fallback
      const plaintext =
        item.type === ClipboardItemType.Html
          ? await this.stripHtml(item.content)
          : (await this.stripRtf(item.content)) || item.content;
      await writeText(plaintext);
      return;
    }

    switch (item.type) {
      case ClipboardItemType.Text:
        await writeText(item.content);
        break;

      case ClipboardItemType.Html:
        await this.writeHtmlContent(item.content);
        break;

      case ClipboardItemType.Image:
        await this.writeImageContent(item.content);
        break;

      case ClipboardItemType.Rtf:
        await this.writeRtfContent(item.content);
        break;

      case ClipboardItemType.Files:
        await this.writeFileContent(item.content);
        break;

      default:
        throw new Error(`Unsupported clipboard item type: ${item.type}`);
    }
  }

  /**
   * Write HTML content to clipboard with fallback
   */
  private async writeHtmlContent(html: string): Promise<void> {
    const div = document.createElement('div');
    div.innerHTML = html;
    const plainText = div.textContent || div.innerText || '';

    await writeHTML(plainText, html);
  }

  /**
   * Write image content to clipboard
   */
  private async writeImageContent(imageData: string): Promise<void> {
    logService.debug(`Writing image to clipboard`);

    if (imageData.startsWith('data:')) {
      // Legacy backward compat: old items stored as data URIs
      // For now, log a warning — these can't be written back with the new plugin
      logService.warn('Cannot write legacy data URI image to clipboard');
      return;
    }

    await writeImage(imageData);
  }

  /**
   * Write RTF content to clipboard
   */
  private async writeRtfContent(rtf: string): Promise<void> {
    const plainText = await this.stripRtf(rtf);
    await writeRTF(plainText || rtf, rtf);
  }

  /**
   * Write file paths to clipboard
   */
  private async writeFileContent(content: string): Promise<void> {
    try {
      const paths: string[] = JSON.parse(content);
      await writeFiles(paths);
    } catch (error) {
      logService.error(`Failed to write files to clipboard: ${error}`);
      throw error;
    }
  }

  /**
   * Get recent clipboard items
   */
  public async getRecentItems(limit = 30): Promise<ClipboardHistoryItem[]> {
    try {
      await clipboardHistoryStore.loadInitial(limit);
      const items = [...clipboardHistoryStore.favorites, ...clipboardHistoryStore.recent];
      return JSON.parse(JSON.stringify(items)) as ClipboardHistoryItem[];
    } catch (err) {
      void feedbackService.report({
        source: 'frontend',
        kind: 'clipboard/load-failed',
        severity: 'error',
        retryable: false,
        developerDetail: String(err),
      });
      return [];
    }
  }

  /**
   * Toggle favorite status of a history item
   */
  public async toggleItemFavorite(itemId: string): Promise<boolean> {
    try {
      await clipboardHistoryStore.toggleFavorite(itemId);
      return true;
    } catch (error) {
      logService.error(`Error toggling item favorite status: ${error}`);
      return false;
    }
  }

  /**
   * Set custom display title of a history item
   */
  public async setItemCustomTitle(itemId: string, title?: string | null): Promise<boolean> {
    try {
      await clipboardHistoryStore.setCustomTitle(itemId, title);
      return true;
    } catch (error) {
      logService.error(`Error setting item custom title: ${error}`);
      return false;
    }
  }

  /**
   * Delete an item from history
   */
  public async deleteItem(itemId: string): Promise<boolean> {
    try {
      const res: ClipboardDeleteResult = await clipboardHistoryStore.deleteHistoryItem(itemId);
      if (res.imageContentPath) {
        await this.deleteImageFromCache(res.imageContentPath);
      }
      return true;
    } catch (err) {
      void feedbackService.report({
        source: 'frontend',
        kind: 'clipboard/delete-failed',
        severity: 'error',
        retryable: false,
        developerDetail: String(err),
      });
      return false;
    }
  }

  /**
   * Clear non-favorite items from history
   */
  public async clearNonFavorites(): Promise<boolean> {
    try {
      const res: ClipboardClearResult = await clipboardHistoryStore.clearHistory();
      for (const path of res.removedImagePaths) {
        await this.deleteImageFromCache(path);
      }
      return true;
    } catch (err) {
      void feedbackService.report({
        source: 'frontend',
        kind: 'clipboard/clear-failed',
        severity: 'error',
        retryable: false,
        developerDetail: String(err),
      });
      return false;
    }
  }

  /**
   * Search clipboard history for matching text items.
   */
  public async searchHistory(query: string, limit = 50): Promise<ClipboardHistoryItem[]> {
    try {
      const res = await commands.clipboardSearch(query, limit);
      if (!res) return [];
      return res.items as unknown as ClipboardHistoryItem[];
    } catch (err) {
      logService.error(`Failed to search clipboard history: ${err}`);
      return [];
    }
  }

  public async listInitial(limit = 100, filter?: ClipboardFilter): Promise<ClipboardInitialPage> {
    await clipboardHistoryStore.loadInitial(limit, filter as commands.ClipboardFilter | undefined);
    return JSON.parse(
      JSON.stringify({
        favorites: clipboardHistoryStore.favorites,
        recent: clipboardHistoryStore.recent,
        nextCursor: clipboardHistoryStore.nextOlderCursor,
      }),
    ) as ClipboardInitialPage;
  }

  public async listOlder(
    cursor: ClipboardCursor,
    limit = 200,
    filter?: ClipboardFilter,
  ): Promise<ClipboardOlderPage> {
    const page = filter
      ? await commands.clipboardListOlder(cursor, limit, filter as commands.ClipboardFilter)
      : await commands.clipboardListOlder(cursor, limit);
    return {
      items: page.items as unknown as ClipboardHistoryItem[],
      nextCursor: page.nextCursor,
    };
  }

  public async search(
    query: string,
    limit = 50,
    filter?: ClipboardFilter,
  ): Promise<ClipboardSearchResult> {
    const res = filter
      ? await commands.clipboardSearch(query, limit, filter as commands.ClipboardFilter)
      : await commands.clipboardSearch(query, limit);
    return {
      items: res.items as unknown as ClipboardHistoryItem[],
      indexState: res.indexState,
    };
  }

  public async listSourceApps(): Promise<SourceAppSummary[]> {
    const apps = await commands.clipboardListSourceApps();
    return apps.map((app) => ({
      name: app.name,
      bundleId: app.bundleId ?? undefined,
      count: app.count,
    }));
  }

  public async getItem(id: string): Promise<ClipboardHistoryItem | null> {
    const item = (await clipboardHistoryStore.fetchFullItem(id)) as
      (ClipboardHistoryItem & { content?: string }) | null;
    if (!item) return null;

    if (
      item.type === ClipboardItemType.Image &&
      item.content &&
      !item.content.startsWith('data:')
    ) {
      try {
        const bytes = await readFile(item.content);
        const binary = Array.from(bytes as Uint8Array, (b) => String.fromCharCode(b)).join('');
        const mime = item.metadata?.mimeType || 'image/png';
        return {
          ...item,
          imageDataUrl: `data:${mime};base64,${btoa(binary)}`,
        };
      } catch (err) {
        logService.warn(`Failed to resolve image data URL for ${id}: ${err}`);
      }
    }
    return item;
  }

  public async pasteMerged(ids: string[]): Promise<ClipboardMergePasteResult> {
    if (ids.length < 2) {
      return { pasted: false, skippedCount: 0 };
    }
    if (!(await this.ensureAccessibilityForPaste())) {
      return { pasted: false, skippedCount: 0 };
    }
    const merged = await commands.clipboardGetMergedText(ids);
    const text = merged?.text ?? '';
    const skippedCount = merged?.skippedCount ?? 0;
    if (!text.trim()) {
      return { pasted: false, skippedCount };
    }
    await this.pasteItem({
      id: 'merged-selection',
      type: ClipboardItemType.Text,
      content: text,
      createdAt: Date.now(),
      favorite: false,
    });
    return { pasted: true, skippedCount };
  }

  /**
   * Merge the given items' text (same native merge as `pasteMerged`) and put it
   * on the system clipboard as plain text. Never pastes: no Accessibility check,
   * no window hide, no synthetic keystroke. Closing the launcher is the caller's call.
   */
  public async copyMerged(ids: string[]): Promise<ClipboardMergeCopyResult> {
    if (ids.length < 2) {
      return { copied: false, skippedCount: 0 };
    }
    const merged = await commands.clipboardGetMergedText(ids);
    const text = merged?.text ?? '';
    const skippedCount = merged?.skippedCount ?? 0;
    if (!text.trim()) {
      return { copied: false, skippedCount };
    }
    await this.writeToClipboard({
      id: 'merged-selection',
      type: ClipboardItemType.Text,
      content: text,
      createdAt: Date.now(),
      favorite: false,
    });
    return { copied: true, skippedCount };
  }

  /**
   * Normalize image data to ensure consistent format
   */
  public normalizeImageData(content: string): string {
    // Clean up the data URI if needed (some images have "data:image/png;base64, " with an extra space)
    let normalizedContent = content.replace('data:image/png;base64, ', 'data:image/png;base64,');

    // Ensure proper data URI format
    if (!normalizedContent.startsWith('data:')) {
      normalizedContent = `data:image/png;base64,${normalizedContent}`;
    }

    return normalizedContent;
  }

  /**
   * Check if image data is valid
   */
  public isValidImageData(content: string): boolean {
    if (!content) return false;

    // Basic checks for valid content
    if (content.includes('AAAAAAAA')) {
      return false; // Placeholder data
    }

    return true;
  }

  /**
   * Read the current content from the clipboard
   */
  public async readCurrentClipboard(): Promise<{
    type: ClipboardItemType;
    content: string;
  }> {
    try {
      if (await hasImage()) {
        const img = await readImage();
        if (img?.path) {
          return { type: ClipboardItemType.Image, content: img.path };
        }
      }

      if (await hasHTML()) {
        const html = await readHTML();
        if (html) {
          return { type: ClipboardItemType.Html, content: html };
        }
      }

      if (await hasRTF()) {
        const rtf = await readRTF();
        if (rtf) {
          return { type: ClipboardItemType.Rtf, content: rtf };
        }
      }

      if (await hasFiles()) {
        const files = await readFiles();
        if (files?.paths?.length) {
          return { type: ClipboardItemType.Files, content: JSON.stringify(files.paths) };
        }
      }

      const text = await readText();
      if (text) {
        return { type: ClipboardItemType.Text, content: text };
      }

      return { type: ClipboardItemType.Text, content: '' };
    } catch (error) {
      logService.error(`Failed to read from clipboard: ${error}`);
      return { type: ClipboardItemType.Text, content: '' };
    }
  }

  /**
   * Read the current clipboard as plain text only.
   *
   * Unlike `readCurrentClipboard`, this does not care about HTML/RTF/image/files
   * flavors — it asks the OS for the plain-text representation directly. This is
   * what consumers want when they need text to feed into another system (search,
   * URL templates, snippets, etc.) regardless of what format the user copied from.
   */
  public async readCurrentText(): Promise<string> {
    try {
      const text = await readText();
      return text ?? '';
    } catch (error) {
      logService.error(`Failed to read text from clipboard: ${error}`);
      return '';
    }
  }
}

export const clipboardHistoryService = new ClipboardHistoryService();
