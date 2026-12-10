import { marked } from 'marked';

export const MAX_PREVIEW_CHARS = 50_000;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function isContentTruncated(content: string, maxChars = MAX_PREVIEW_CHARS): boolean {
  return content.length > maxChars;
}

/**
 * Strip `<script>`, `<style>`, `on*` event attributes, and `javascript:` URLs
 * from HTML or rendered markdown so it can be safely mounted via `{@html}` or `innerHTML`.
 */
export function sanitizeHtml(html: string, maxChars = MAX_PREVIEW_CHARS): string {
  const raw = html.length > maxChars ? html.substring(0, maxChars) : html;
  if (!raw) return '';

  let out = '';
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const lower = raw.slice(i, i + 8).toLowerCase();
    if (lower.startsWith('<script')) {
      const endIdx = raw.toLowerCase().indexOf('</' + 'script', i);
      if (endIdx === -1) break;
      const closeIdx = raw.indexOf('>', endIdx);
      if (closeIdx === -1) break;
      i = closeIdx + 1;
      continue;
    }
    if (lower.startsWith('<style')) {
      const endIdx = raw.toLowerCase().indexOf('</' + 'style', i);
      if (endIdx === -1) break;
      const closeIdx = raw.indexOf('>', endIdx);
      if (closeIdx === -1) break;
      i = closeIdx + 1;
      continue;
    }

    if (raw[i] === '<') {
      const tagEnd = raw.indexOf('>', i);
      if (tagEnd === -1) {
        out += raw.slice(i);
        break;
      }
      const tagContent = raw.slice(i, tagEnd + 1);
      let cleanTag = '';
      const spaceIdx = tagContent.search(/[\s>]/);
      const tagName = spaceIdx === -1 ? tagContent : tagContent.slice(0, spaceIdx);
      cleanTag += tagName;

      let j = tagName.length;
      while (j < tagContent.length) {
        const c = tagContent[j];
        if (c === '>') {
          cleanTag += '>';
          break;
        }
        if (/\s/.test(c)) {
          cleanTag += c;
          j++;
          continue;
        }
        const attrNameStart = j;
        while (j < tagContent.length && !/[\s=>]/.test(tagContent[j])) {
          j++;
        }
        const attrName = tagContent.slice(attrNameStart, j);
        let attrValue = '';
        while (j < tagContent.length && /\s/.test(tagContent[j])) {
          j++;
        }
        if (tagContent[j] === '=') {
          j++;
          while (j < tagContent.length && /\s/.test(tagContent[j])) {
            j++;
          }
          if (tagContent[j] === '"' || tagContent[j] === "'") {
            const quote = tagContent[j];
            j++;
            const valStart = j;
            while (j < tagContent.length && tagContent[j] !== quote) {
              j++;
            }
            attrValue = quote + tagContent.slice(valStart, j) + quote;
            if (j < tagContent.length) j++;
          } else {
            const valStart = j;
            while (j < tagContent.length && !/[\s>]/.test(tagContent[j])) {
              j++;
            }
            attrValue = tagContent.slice(valStart, j);
          }
        }

        const attrLower = attrName.toLowerCase();
        const isDangerous =
          attrLower.startsWith('on') ||
          ((attrLower === 'href' || attrLower === 'src') &&
            attrValue.toLowerCase().includes('javascript:'));

        if (!isDangerous) {
          cleanTag += attrName + (attrValue ? '=' + attrValue : '');
        } else if (cleanTag.endsWith(' ')) {
          cleanTag = cleanTag.slice(0, -1);
        }
      }

      out += cleanTag;
      i = tagEnd + 1;
    } else {
      out += raw[i];
      i++;
    }
  }

  return out;
}

export interface RenderMarkdownOptions {
  maxChars?: number;
  breaks?: boolean;
}

const mdRenderer = new marked.Renderer();
mdRenderer.code = function (token) {
  const lang = token.lang ?? '';
  const code = token.text ?? '';
  const langLabel = lang ? `<span class="md-code-lang">${escapeHtml(lang)}</span>` : '';
  return (
    `<div class="md-code-block">` +
    `<div class="md-code-header">${langLabel}<button type="button" class="md-copy-btn" data-code="${encodeURIComponent(code)}">Copy</button></div>` +
    `<pre><code class="language-${escapeAttr(lang)}">${escapeHtml(code)}</code></pre>` +
    `</div>`
  );
};

/**
 * Render markdown text into sanitized HTML using `.md-*` classes styled by `asyar-sdk/preview.css`.
 */
export function renderMarkdown(text: string, options: RenderMarkdownOptions = {}): string {
  const { maxChars = MAX_PREVIEW_CHARS, breaks = true } = options;
  const input = text.length > maxChars ? text.substring(0, maxChars) : text;
  if (!input) return '';
  const html = marked.parse(input, {
    async: false,
    breaks,
    renderer: mdRenderer,
  }) as string;
  return sanitizeHtml(html, maxChars);
}

/**
 * Delegate click handler for `.md-copy-btn` buttons inside rendered markdown containers.
 */
export async function handleMarkdownCopyClick(
  e: MouseEvent,
  copyFn: (code: string) => Promise<boolean | void> | boolean | void,
): Promise<void> {
  if (!(e.target instanceof Element)) return;
  const btn = e.target.closest<HTMLButtonElement>('button.md-copy-btn');
  if (!btn || btn.disabled) return;

  let code: string;
  try {
    code = decodeURIComponent(btn.dataset.code ?? '');
  } catch {
    return;
  }

  btn.disabled = true;
  try {
    const ok = await copyFn(code);
    if (ok === false) {
      btn.disabled = false;
      return;
    }
    btn.textContent = 'Copied';
    setTimeout(() => {
      btn.textContent = 'Copy';
      btn.disabled = false;
    }, 2000);
  } catch {
    btn.disabled = false;
  }
}

export interface WrapReaderHtmlOptions {
  theme?: 'dark' | 'light';
  pageUrl?: string;
  /** Strip external `http(s)://` `<img>` tags blocked by extension CSP so broken placeholders don't push text offscreen. */
  stripExternalImages?: boolean;
}

/**
 * Wrap extracted HTML in a self-contained Reader Mode document for `<iframe srcdoc>`
 * so web previews inside sandboxed extension views look clean and themed.
 */
export function wrapReaderHtml(bodyHtml: string, options: WrapReaderHtmlOptions = {}): string {
  const isLight = options.theme === 'light';
  let sanitized = sanitizeHtml(bodyHtml);
  if (options.stripExternalImages) {
    sanitized = sanitized.replace(/<img\b[^>]*\bsrc\s*=\s*["']?https?:\/\/[^>]*>/gi, '');
  }
  let baseTag = '';
  if (options.pageUrl) {
    try {
      const origin = new URL(options.pageUrl).origin;
      baseTag = `<base href="${escapeAttr(origin)}/" target="_blank">`;
    } catch {
      // Ignore invalid pageUrl
    }
  }

  const fg = isLight ? '#18181b' : '#f4f4f5';
  const muted = isLight ? '#52525b' : '#a1a1aa';
  const border = isLight ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.12)';
  const surface = isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.06)';
  const accent = isLight ? '#2563eb' : '#60a5fa';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
${baseTag}
<style>
  :root { color-scheme: ${isLight ? 'light' : 'dark'}; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13.5px;
    line-height: 1.65;
    overflow-wrap: break-word;
  }
  body {
    padding: 18px 20px;
    max-width: 100%;
  }
  h1, h2, h3, h4, h5, h6 {
    color: ${fg};
    line-height: 1.3;
    margin: 1.25em 0 0.5em;
    font-weight: 600;
  }
  h1:first-child, h2:first-child, h3:first-child, p:first-child { margin-top: 0; }
  h1 { font-size: 1.45em; border-bottom: 1px solid ${border}; padding-bottom: 0.3em; }
  h2 { font-size: 1.22em; }
  h3 { font-size: 1.08em; }
  p { margin: 0.8em 0; }
  a { color: ${accent}; text-decoration: none; }
  a:hover { text-decoration: underline; }
  ul, ol { margin: 0.8em 0; padding-left: 1.5em; }
  li { margin: 0.3em 0; }
  blockquote {
    margin: 0.9em 0;
    padding: 0.5em 1em;
    border-left: 3px solid ${border};
    background: ${surface};
    color: ${muted};
    border-radius: 4px;
  }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12.5px;
    background: ${surface};
    border-radius: 4px;
  }
  code { padding: 2px 5px; }
  pre { padding: 12px; overflow-x: auto; border: 1px solid ${border}; }
  pre code { padding: 0; background: none; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; font-size: 12.5px; }
  th, td { border: 1px solid ${border}; padding: 6px 10px; text-align: left; }
  th { background: ${surface}; font-weight: 600; }
  hr { border: none; border-top: 1px solid ${border}; margin: 1.4em 0; }
  img, svg, video { max-width: 100%; height: auto; border-radius: 6px; }
  img[alt]:not([src]), img[src=""] { display: none; }
</style>
</head>
<body>${sanitized}</body>
</html>`;
}

function extractQueryTerms(query?: string): string[] {
  if (!query || !query.trim()) return [];
  const terms = query
    .trim()
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{Co}]+/u)
    .filter((t) => t.length > 0);
  return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

/**
 * Highlight search query terms inside a DOM container using `<mark class="search-match">`.
 */
export function highlightInElement(container: HTMLElement, query?: string): void {
  if (!container) return;

  const existingMarks = Array.from(container.querySelectorAll('mark.search-match'));
  if (existingMarks.length > 0) {
    const parentsToNormalize = new Set<Node>();
    for (const mark of existingMarks) {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
        parentsToNormalize.add(parent);
      }
    }
    for (const parent of parentsToNormalize) {
      parent.normalize();
    }
  }

  const terms = extractQueryTerms(query);
  if (terms.length === 0) return;

  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(?<![\\p{L}\\p{N}\\p{Co}])(${escaped.join('|')})`, 'giu');

  if (!regex.test(container.textContent || '')) return;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parentTag = node.parentElement?.tagName;
    if (parentTag !== 'SCRIPT' && parentTag !== 'STYLE') {
      textNodes.push(node as Text);
    }
  }

  let firstMatch: HTMLElement | null = null;
  let matchCount = 0;
  const MAX_HIGHLIGHT_MATCHES = 100;

  for (const textNode of textNodes) {
    const val = textNode.nodeValue;
    if (!val) continue;

    regex.lastIndex = 0;
    if (!regex.test(val)) continue;

    regex.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(val)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(val.slice(lastIdx, match.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'search-match';
      mark.textContent = match[0];
      if (!firstMatch) firstMatch = mark;
      frag.appendChild(mark);
      lastIdx = regex.lastIndex;

      matchCount++;
      if (matchCount >= MAX_HIGHLIGHT_MATCHES) break;
    }

    if (lastIdx < val.length) {
      frag.appendChild(document.createTextNode(val.slice(lastIdx)));
    }

    textNode.parentNode?.replaceChild(frag, textNode);
    if (matchCount >= MAX_HIGHLIGHT_MATCHES) break;
  }

  if (firstMatch && typeof firstMatch.scrollIntoView === 'function') {
    firstMatch.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }
}
