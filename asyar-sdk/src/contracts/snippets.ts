/**
 * Shortcode regex used to validate keys passed to `registerShortcodes`.
 * The launcher uses a byte-equivalent Rust regex (`snippets.rs`). See
 * `shortcode-pattern.contract.test.ts` for the cross-side equivalence check.
 */
export const SHORTCODE_PATTERN = /^:[a-z0-9_+-]{1,32}:$/;

export function isValidShortcode(key: string): boolean {
  return SHORTCODE_PATTERN.test(key);
}

/**
 * `:shortcode:` → expansion string. Expansion is *exactly one grapheme cluster*
 * for emoji use, but the contract does not enforce this — any text is allowed.
 * Keys must match SHORTCODE_PATTERN; the proxy rejects malformed entries before
 * dispatch.
 */
export type ShortcodeMap = Record<string, string>;

export interface SnippetRecord {
  id: string;
  keyword?: string;
  expansion: string;
  name: string;
  createdAt: number;
  pinned?: boolean;
  isPrivate?: boolean;
  redactedKinds?: string[];
}

export interface SnippetCreateInput {
  id?: string;
  name: string;
  keyword?: string;
  expansion: string;
  isPrivate?: boolean;
  pinned?: boolean;
  createdAt?: number;
}

export type SnippetChanges = Partial<Omit<SnippetRecord, 'id' | 'createdAt'>>;

export interface SnippetExpansionStatus {
  permissionGranted: boolean;
  expansionEnabled: boolean;
}

export interface ISnippetsService {
  /**
   * Contribute a static dictionary of shortcode → expansion pairs to the
   * launcher's global keystroke matcher. Calling again replaces the calling
   * extension's previous contribution wholesale. Requires the
   * `snippets:contribute` permission.
   *
   * Keys must match SHORTCODE_PATTERN. Malformed entries cause the proxy to
   * reject the whole call with an error — partial registration is not allowed.
   */
  registerShortcodes(map: ShortcodeMap): Promise<void>;

  /** Remove the calling extension's entire contribution. Idempotent. */
  unregisterShortcodes(): Promise<void>;

  /**
   * Navigate the launcher to the Snippet creation form, optionally pre-filling
   * the expansion text. Requires the `snippets:contribute` permission.
   */
  openCreateForm(opts?: { expansion?: string }): Promise<void>;

  /** Fetch all user snippets. Requires `snippets:read`. */
  getAll(): Promise<SnippetRecord[]>;

  /** Check accessibility permission and global text-expansion status. Requires `snippets:read`. */
  getStatus(): Promise<SnippetExpansionStatus>;

  /** Consume any pending prefill expansion set by `openCreateForm()`. Requires `snippets:read`. */
  consumeCreatePrefill(): Promise<string | null>;

  /** Subscribe to host snippet store changes. Returns disposer. Requires `snippets:read`. */
  onChanged(callback: () => void): () => void;

  /** Create a snippet (runs secret redaction and syncs to Rust). Requires `snippets:manage`. */
  create(input: SnippetCreateInput): Promise<SnippetRecord>;

  /** Update an existing snippet and sync to Rust. Requires `snippets:manage`. */
  update(id: string, changes: SnippetChanges): Promise<SnippetRecord | null>;

  /** Delete a snippet by id and sync to Rust. Requires `snippets:manage`. */
  remove(id: string): Promise<void>;

  /** Toggle pinned state on a snippet and sync to Rust. Requires `snippets:manage`. */
  togglePin(id: string): Promise<void>;

  /** Toggle private (excluded from cloud sync) state on a snippet. Requires `snippets:manage`. */
  togglePrivate(id: string): Promise<void>;

  /** Remove all snippets and sync to Rust. Requires `snippets:manage`. */
  clearAll(): Promise<void>;

  /** Resolve template placeholders, copy to clipboard, hide launcher, and paste. Requires `snippets:manage`. */
  paste(expansion: string): Promise<void>;

  /** Enable or disable global text expansion. Requires `snippets:manage`. */
  setExpansionEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }>;

  /** Open macOS/OS accessibility preferences for text expansion. Requires `snippets:manage`. */
  openAccessibilityPreferences(): Promise<void>;
}
