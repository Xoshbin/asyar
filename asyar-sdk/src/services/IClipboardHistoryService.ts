import type {
  ClipboardCursor,
  ClipboardFilter,
  ClipboardHistoryItem,
  ClipboardInitialPage,
  ClipboardItemType,
  ClipboardMergeCopyResult,
  ClipboardMergePasteResult,
  ClipboardOlderPage,
  ClipboardSearchResult,
  SourceAppSummary,
} from '../types';

/**
 * Interface for Clipboard History Service
 */
export interface IClipboardHistoryService {
  initialize(): Promise<void>;
  /**
   * Subscribe caller to clipboard capture. Native monitoring begins if this is
   * the first subscriber. Caller identity is host-injected.
   */
  subscribeCapture(): Promise<void>;
  /**
   * Unsubscribe caller from clipboard capture. Native monitoring stops if this
   * is the final subscriber.
   */
  unsubscribeCapture(): Promise<void>;
  formatClipboardItem(item: ClipboardHistoryItem): string;
  pasteItem(item: ClipboardHistoryItem): Promise<void>;
  /** @deprecated Use `context.hideLauncher()` instead. Remove in 0.2.0. */
  hideWindow(): Promise<void>;
  simulatePaste(): Promise<boolean>;
  writeToClipboard(item: ClipboardHistoryItem): Promise<void>;
  getRecentItems(limit?: number): Promise<ClipboardHistoryItem[]>;
  searchHistory(query: string): Promise<ClipboardHistoryItem[]>;
  /** Paginated initial load: favorites + first page of recent items + cursor. */
  listInitial(limit?: number, filter?: ClipboardFilter): Promise<ClipboardInitialPage>;
  /** Load older items before `cursor`. */
  listOlder(
    cursor: ClipboardCursor,
    limit?: number,
    filter?: ClipboardFilter,
  ): Promise<ClipboardOlderPage>;
  /** Full-text search with optional filter and index readiness state. */
  search(query: string, limit?: number, filter?: ClipboardFilter): Promise<ClipboardSearchResult>;
  /** Distinct source applications present in clipboard history. */
  listSourceApps(): Promise<SourceAppSummary[]>;
  /** Fetch a single item with full content (and `imageDataUrl` for cached images). */
  getItem(id: string): Promise<ClipboardHistoryItem | null>;
  /**
   * Merge multiple text items (in `ids` order) and paste them into the frontmost app.
   * Performs host accessibility permission checks before pasting.
   */
  pasteMerged(ids: string[]): Promise<ClipboardMergePasteResult>;
  /**
   * Merge multiple text items (in `ids` order) and write the result to the system
   * clipboard as plain text, without pasting. Merging is identical to `pasteMerged`.
   * Does not check accessibility permission, hide the launcher, or simulate a paste.
   */
  copyMerged(ids: string[]): Promise<ClipboardMergeCopyResult>;
  toggleItemFavorite(itemId: string): Promise<boolean>;
  deleteItem(itemId: string): Promise<boolean>;
  clearNonFavorites(): Promise<boolean>;
  /** Set or clear a custom display title for a clipboard item. */
  setItemCustomTitle(itemId: string, title?: string | null): Promise<boolean>;
  normalizeImageData(content: string): string;
  isValidImageData(content: string): boolean;
  readCurrentClipboard(): Promise<{ type: ClipboardItemType; content: string }>;
  /**
   * Read the current clipboard as plain text, regardless of whether the
   * clipboard also holds HTML/RTF/image/files flavors. Returns an empty string
   * if the clipboard has no text representation or cannot be read.
   */
  readCurrentText(): Promise<string>;
  /** Strip HTML tags/entities, returning plain text. */
  stripHtml(html: string): Promise<string>;
  /** Strip RTF control words/markup, returning plain text. */
  stripRtf(rtf: string): Promise<string>;
}
