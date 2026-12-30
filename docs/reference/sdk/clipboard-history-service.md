### 8.3 `ClipboardHistoryService` — Full clipboard access

**Runs in:** view only. Clipboard reads/writes are tied to user interaction
and live in the view's proxy bag.

**Permission required:**

- `clipboard:read`: explicit current clipboard reads (`readCurrentClipboard`, `readCurrentText`).
- `clipboard:write`: clipboard writes and simulated paste (`writeToClipboard`, `copyMerged`, `pasteItem`, `simulatePaste`).
- `clipboard-history:read`: querying stored history (`getRecentItems`, `searchHistory`).
- `clipboard-history:capture`: subscribing to background capture (`subscribeCapture`, `unsubscribeCapture`).
- `clipboard-history:manage`: managing stored history (`deleteItem`, `toggleItemFavorite`, `clearNonFavorites`).
- `stripHtml`/`stripRtf` are permission-free (pure compute transforms of caller-supplied markup).

```typescript
interface IClipboardHistoryService {
  // Read current clipboard
  readCurrentClipboard(): Promise<{ type: ClipboardItemType; content: string }>;
  readCurrentText(): Promise<string>;

  // Query stored history (requires clipboard-history:read)
  getRecentItems(limit?: number): Promise<ClipboardHistoryItem[]>;
  searchHistory(query: string): Promise<ClipboardHistoryItem[]>;

  // Write (requires clipboard:write)
  writeToClipboard(item: ClipboardHistoryItem): Promise<void>;
  copyMerged(ids: string[]): Promise<ClipboardMergeCopyResult>;
  pasteItem(item: ClipboardHistoryItem): Promise<void>;
  simulatePaste(): Promise<boolean>;

  // Scoped capture subscription (requires clipboard-history:capture)
  subscribeCapture(): Promise<void>;
  unsubscribeCapture(): Promise<void>;

  // Manage history (requires clipboard-history:manage)
  toggleItemFavorite(itemId: string): Promise<boolean>;
  setItemCustomTitle(itemId: string, customTitle?: string | null): Promise<boolean>;
  deleteItem(itemId: string): Promise<boolean>;
  clearNonFavorites(): Promise<boolean>;

  // Utilities
  formatClipboardItem(item: ClipboardHistoryItem): string;
  normalizeImageData(content: string): string;
  isValidImageData(content: string): boolean;
  initialize(): Promise<void>;
  /** @deprecated Use `context.hideLauncher()` instead. Remove in 0.2.0. */
  hideWindow(): Promise<void>;

  // Markup stripping — no permission required (see note below)
  stripHtml(html: string): Promise<string>;
  stripRtf(rtf: string): Promise<string>;
}

// Clipboard item types
enum ClipboardItemType {
  Text = 'text',
  Html = 'html',
  Rtf = 'rtf',
  Image = 'image',
  Files = 'files',
}

// Optional metadata captured with the item (shape depends on type)
interface ClipboardItemMetadata {
  width?: number; // Image items
  height?: number; // Image items
  fileCount?: number; // Files items
  fileNames?: string[]; // Files items
  sizeBytes?: number;
  mimeType?: string;
}

// Source application info captured at copy time.
// bundleId is set on macOS; path is set on Windows/Linux (and macOS bundle path).
// iconUrl is resolved from the icon cache at capture time — may be absent.
interface ClipboardSourceApp {
  name: string;
  bundleId?: string;
  path?: string;
  windowTitle?: string;
  iconUrl?: string;
}

interface ClipboardHistoryItem {
  id: string;
  type: ClipboardItemType;
  content?: string;
  preview?: string;
  createdAt: number;
  favorite: boolean;
  metadata?: ClipboardItemMetadata;
  sourceApp?: ClipboardSourceApp;
  customTitle?: string;
}

// Result of copyMerged()
interface ClipboardMergeCopyResult {
  copied: boolean; // true when merged text was written to the clipboard
  // Image and file items left out of the merge. Ids that no longer exist and
  // items with no content are also left out but NOT counted, so 0 does not
  // guarantee every requested item was included.
  skippedCount: number;
}
```

**Usage:**

```typescript
const clip = context.getService<IClipboardHistoryService>('clipboard');

// Read what is currently on the clipboard (format-aware)
const current = await clip.readCurrentClipboard();
if (current.type === 'text') {
  console.log(current.content);
}

// Read the current clipboard as plain text, regardless of flavor (HTML/RTF/files
// are coerced to their text representation). Useful when feeding clipboard
// content into search, URL templates, or snippets.
const text = await clip.readCurrentText();

// Get the 20 most recent clipboard history items
const items = await clip.getRecentItems(20);

// Each item may carry the app it was copied from (name + icon + window title).
// Useful for building filters ("show only items from Chrome") or for providing
// richer UI in clipboard-manager extensions.
for (const item of items) {
  if (item.sourceApp) {
    console.log(`${item.preview} — from ${item.sourceApp.name}`);
  }
}

// Write a new text item to the clipboard
await clip.writeToClipboard({
  id: crypto.randomUUID(),
  type: ClipboardItemType.Text,
  content: 'Hello from my extension',
  createdAt: Date.now(),
  favorite: false,
});

// Merge several history items (in the order given) and copy the result to the
// clipboard as plain text, without pasting. HTML/RTF items are reduced to their
// text, items are joined with newlines, and images/files are skipped and counted.
const { copied, skippedCount } = await clip.copyMerged(items.slice(0, 2).map((item) => item.id));
if (!copied) {
  // Fewer than two ids, or nothing mergeable (empty / whitespace-only result).
  // The clipboard was left untouched.
}

// Paste an item by simulating keyboard paste
await clip.pasteItem(items[0]);

// Favorite/unfavorite an item (survives clearNonFavorites)
const isFavorite = await clip.toggleItemFavorite(items[0].id);

// Delete a specific item
await clip.deleteItem(items[0].id);

// Check if a content string is valid base64 image data
if (clip.isValidImageData(someContent)) {
  const normalized = clip.normalizeImageData(someContent);
}

// Extract plain text from markup you already have (e.g. from
// readCurrentClipboard() when current.type is 'html' or 'rtf').
// No permission required — you supply the markup, the host never reads
// the system clipboard for this call.
if (current.type === 'html') {
  const plain = await clip.stripHtml(current.content);
}
if (current.type === 'rtf') {
  const plain = await clip.stripRtf(current.content);
}
```

**`copyMerged(ids)`** only writes to the clipboard. It does not check Accessibility
permission, hide the launcher window, or simulate a paste, so call
`context.hideLauncher()` yourself if the launcher should close afterwards. With fewer than two ids it returns
`{ copied: false, skippedCount: 0 }`; when the merged text is empty or whitespace-only
it returns `copied: false` with the `skippedCount` preserved. In both cases nothing is
written. Requires `asyar-sdk` 4.24.0 or later.

---
