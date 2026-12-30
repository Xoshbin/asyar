import type { IClipboardHistoryService } from './IClipboardHistoryService';
import type {
  ClipboardCursor,
  ClipboardFilter,
  ClipboardHistoryItem,
  ClipboardInitialPage,
  ClipboardMergeCopyResult,
  ClipboardMergePasteResult,
  ClipboardOlderPage,
  ClipboardSearchResult,
  SourceAppSummary,
} from '../types';
import { ClipboardItemType } from '../types';
import { BaseServiceProxy } from './BaseServiceProxy';

export class ClipboardHistoryServiceProxy
  extends BaseServiceProxy
  implements IClipboardHistoryService
{
  initialize(): Promise<void> {
    return this.broker.invoke<void>('clipboard:initialize');
  }

  subscribeCapture(): Promise<void> {
    return this.broker.invoke<void>('clipboard:subscribeCapture');
  }

  unsubscribeCapture(): Promise<void> {
    return this.broker.invoke<void>('clipboard:unsubscribeCapture');
  }

  formatClipboardItem(item: ClipboardHistoryItem): string {
    if (item.type === ClipboardItemType.Text || item.type === ClipboardItemType.Html) {
      return item.content || '';
    }
    if (item.type === ClipboardItemType.Rtf) {
      return item.content || '[RTF item]';
    }
    if (item.type === ClipboardItemType.Files) {
      try {
        const paths = JSON.parse(item.content || '[]');
        return `[${paths.length} file${paths.length !== 1 ? 's' : ''}]`;
      } catch {
        return '[Files]';
      }
    }
    return `[${item.type} item]`;
  }

  pasteItem(item: ClipboardHistoryItem): Promise<void> {
    return this.broker.invoke<void>('clipboard:pasteItem', { item });
  }

  /** @deprecated Use `context.hideLauncher()` instead. Remove in 0.2.0. */
  hideWindow(): Promise<void> {
    return this.broker.invoke<void>('clipboard:hideWindow');
  }

  simulatePaste(): Promise<boolean> {
    return this.broker.invoke<boolean>('clipboard:simulatePaste');
  }

  writeToClipboard(item: ClipboardHistoryItem): Promise<void> {
    return this.broker.invoke<void>('clipboard:writeToClipboard', { item });
  }

  getRecentItems(limit?: number): Promise<ClipboardHistoryItem[]> {
    return this.broker.invoke<ClipboardHistoryItem[]>('clipboard:getRecentItems', { limit });
  }

  searchHistory(query: string): Promise<ClipboardHistoryItem[]> {
    return this.broker.invoke<ClipboardHistoryItem[]>('clipboard:searchHistory', { query });
  }

  listInitial(limit?: number, filter?: ClipboardFilter): Promise<ClipboardInitialPage> {
    return this.broker.invoke<ClipboardInitialPage>('clipboard:listInitial', { limit, filter });
  }

  listOlder(
    cursor: ClipboardCursor,
    limit?: number,
    filter?: ClipboardFilter,
  ): Promise<ClipboardOlderPage> {
    return this.broker.invoke<ClipboardOlderPage>('clipboard:listOlder', { cursor, limit, filter });
  }

  search(query: string, limit?: number, filter?: ClipboardFilter): Promise<ClipboardSearchResult> {
    return this.broker.invoke<ClipboardSearchResult>('clipboard:search', { query, limit, filter });
  }

  listSourceApps(): Promise<SourceAppSummary[]> {
    return this.broker.invoke<SourceAppSummary[]>('clipboard:listSourceApps');
  }

  getItem(id: string): Promise<ClipboardHistoryItem | null> {
    return this.broker.invoke<ClipboardHistoryItem | null>('clipboard:getItem', { id });
  }

  pasteMerged(ids: string[]): Promise<ClipboardMergePasteResult> {
    return this.broker.invoke<ClipboardMergePasteResult>('clipboard:pasteMerged', { ids });
  }

  copyMerged(ids: string[]): Promise<ClipboardMergeCopyResult> {
    return this.broker.invoke<ClipboardMergeCopyResult>('clipboard:copyMerged', { ids });
  }

  toggleItemFavorite(itemId: string): Promise<boolean> {
    return this.broker.invoke<boolean>('clipboard:toggleItemFavorite', { itemId });
  }

  deleteItem(itemId: string): Promise<boolean> {
    return this.broker.invoke<boolean>('clipboard:deleteItem', { itemId });
  }

  clearNonFavorites(): Promise<boolean> {
    return this.broker.invoke<boolean>('clipboard:clearNonFavorites');
  }

  setItemCustomTitle(itemId: string, title?: string | null): Promise<boolean> {
    return this.broker.invoke<boolean>('clipboard:setItemCustomTitle', { itemId, title });
  }

  normalizeImageData(content: string): string {
    if (content.startsWith('data:image')) return content;
    return `data:image/png;base64,${content}`;
  }

  isValidImageData(content: string): boolean {
    return content.startsWith('data:image') || /^[A-Za-z0-9+/=]+$/.test(content);
  }

  readCurrentClipboard(): Promise<{ type: ClipboardItemType; content: string }> {
    return this.broker.invoke<{ type: ClipboardItemType; content: string }>(
      'clipboard:readCurrentClipboard',
    );
  }

  readCurrentText(): Promise<string> {
    return this.broker.invoke<string>('clipboard:readCurrentText');
  }

  stripHtml(html: string): Promise<string> {
    return this.broker.invoke<string>('clipboard:stripHtml', { html });
  }

  stripRtf(rtf: string): Promise<string> {
    return this.broker.invoke<string>('clipboard:stripRtf', { rtf });
  }
}
