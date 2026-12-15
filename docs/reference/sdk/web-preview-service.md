### `WebPreviewService` — Browser-grade URL & HTML previews

`WebPreviewService` lets extensions render copied URLs or raw HTML snippets like a normal browser — with real webpage CSS, layout, fonts, and images — inside a sandboxed `<iframe>` without weakening `EXTENSION_CSP`.

```ts
import type { IWebPreviewService } from 'asyar-sdk/contracts';

const webPreview = context.getService<IWebPreviewService>('webPreview');
```

| Context  | Available |
| -------- | --------- |
| `view`   | Yes       |
| `worker` | Yes       |

---

## How it works

Instead of allowing arbitrary `https:` scripts, styles, or frames inside extension views, Asyar prepares the document in Rust and serves it from a dedicated host-managed custom URI scheme:

- **macOS / Linux:** `asyar-preview://localhost/<token>`
- **Windows (WebView2):** `http://asyar-preview.localhost/<token>`

Documents served from `asyar-preview://` carry their own strict response CSP (`script-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `object-src 'none'`, `form-action 'none'`) and `Cache-Control: no-store`. Extensions mount the returned `previewUrl` in `<iframe src={previewUrl} sandbox="" tabindex="-1">`:

- **Real layout & styling:** Remote stylesheets, fonts, images, and media load normally for URL previews (and for HTML previews when `allowRemoteResources: true`).
- **Zero untrusted JS:** `<script>` tags and `<meta http-equiv="Content-Security-Policy|refresh">` are stripped in Rust and blocked by `script-src 'none'`.
- **SSRF-safe:** `createFromUrl()` uses Asyar's SSRF-validated HTTP client (`validate_url_for_ssrf` + redirect validation) and rejects non-HTML responses (`status: 'unsupported'`) or payloads larger than 2 MiB (`status: 'error'`).
- **Bounded store:** Previews live in an in-memory LRU cache (32 entries max, 10-minute TTL). Call `revoke(token)` when an entry is evicted or your view unmounts.

---

## Interface

```ts
export interface WebPreviewUrlOptions {
  timeout?: number;
}

export interface WebPreviewHtmlOptions {
  baseUrl?: string;
  allowRemoteResources?: boolean;
}

export interface WebPreviewResult {
  status: 'ok' | 'unsupported' | 'error';
  previewUrl?: string;
  token?: string;
  finalUrl?: string;
  contentType?: string;
  title?: string;
  description?: string;
  /** True when the HTML body looks like an empty client-side SPA shell. */
  isLikelySpa?: boolean;
  error?: string;
}

export interface IWebPreviewService {
  createFromUrl(url: string, options?: WebPreviewUrlOptions): Promise<WebPreviewResult>;
  createFromHtml(html: string, options?: WebPreviewHtmlOptions): Promise<WebPreviewResult>;
  revoke(token: string): Promise<void>;
}
```

---

## Permissions

| Method                                                 | Required permission |
| ------------------------------------------------------ | ------------------- |
| `createFromUrl(url, options?)`                         | `network`           |
| `createFromHtml(html, { allowRemoteResources: true })` | `network`           |
| `createFromHtml(html)` (offline default)               | None                |
| `revoke(token)`                                        | None (owner-scoped) |

---

## Example (Svelte view)

```svelte
<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { IWebPreviewService, WebPreviewResult } from 'asyar-sdk/contracts';
  import type { ExtensionContext } from 'asyar-sdk/view';

  let { context }: { context: ExtensionContext } = $props();
  const webPreview = context.getService<IWebPreviewService>('webPreview');

  let urlInput = $state('https://example.com');
  let preview = $state<WebPreviewResult | null>(null);

  async function loadUrl(url: string) {
    if (preview?.token) void webPreview.revoke(preview.token);
    preview = await webPreview.createFromUrl(url, { timeout: 15_000 });
  }

  onDestroy(() => {
    if (preview?.token) void webPreview.revoke(preview.token);
  });
</script>

<div>
  <input type="url" bind:value={urlInput} />
  <button type="button" onclick={() => void loadUrl(urlInput)}>Preview</button>
</div>

{#if preview?.status === 'ok' && preview.previewUrl && !preview.isLikelySpa}
  <iframe
    src={preview.previewUrl}
    sandbox=""
    tabindex="-1"
    title={preview.title || 'Page preview'}
    style="width: 100%; height: 100%; border: none; background: #fff;"
  ></iframe>
{:else if preview}
  <!-- Fallback card for empty client-side SPAs, non-HTML URLs, or errors -->
  <div>
    {#if preview.title}<h3>{preview.title}</h3>{/if}
    {#if preview.description}<p>{preview.description}</p>{/if}
    {#if preview.status === 'unsupported'}
      <p>
        Cannot preview {preview.contentType ?? 'this content type'}: {preview.finalUrl ?? urlInput}
      </p>
    {:else if preview.status === 'error'}
      <p>{preview.error ?? 'Failed to load preview'}</p>
    {/if}
  </div>
{/if}
```
