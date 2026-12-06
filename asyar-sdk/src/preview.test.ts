import { describe, expect, it } from 'vitest';
import {
  MAX_PREVIEW_CHARS,
  escapeHtml,
  isContentTruncated,
  renderMarkdown,
  sanitizeHtml,
  wrapReaderHtml,
} from './preview';

describe('asyar-sdk/preview', () => {
  it('escapeHtml escapes special characters', () => {
    expect(escapeHtml('<div class="a">&</div>')).toBe('&lt;div class="a"&gt;&amp;&lt;/div&gt;');
  });

  it('sanitizeHtml strips script, style, event handlers, and javascript URLs', () => {
    const dirty =
      '<p onclick="alert(1)">Hello</p><script>evil()</script><style>body{}</style>' +
      '<a href="javascript:alert(2)" title="ok">bad</a><a href="https://asyar.app">good</a>';
    const clean = sanitizeHtml(dirty);
    expect(clean).toContain('<p>Hello</p>');
    expect(clean).not.toContain('script');
    expect(clean).not.toContain('style');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('href="https://asyar.app"');
  });

  it('isContentTruncated detects content exceeding MAX_PREVIEW_CHARS', () => {
    const long = 'a'.repeat(MAX_PREVIEW_CHARS + 10);
    expect(isContentTruncated(long)).toBe(true);
    expect(sanitizeHtml(long).length).toBe(MAX_PREVIEW_CHARS);
  });

  it('renderMarkdown renders headings and fenced code blocks with copy button', () => {
    const html = renderMarkdown('# Title\n\n```ts\nconst x = 1;\n```');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('class="md-code-block"');
    expect(html).toContain('class="md-copy-btn"');
    expect(html).toContain('data-code="const%20x%20%3D%201%3B"');
  });

  it('wrapReaderHtml wraps body in styled reader document and strips scripts', () => {
    const doc = wrapReaderHtml(
      '<h1>Article</h1><img src="https://example.com/logo.png"><script>evil()</script>',
      {
        theme: 'dark',
        pageUrl: 'https://example.com/post',
        stripExternalImages: true,
      },
    );
    expect(doc).toContain('<!DOCTYPE html>');
    expect(doc).toContain('background: transparent;');
    expect(doc).toContain('<base href="https://example.com/" target="_blank">');
    expect(doc).toContain('<h1>Article</h1>');
    expect(doc).not.toContain('https://example.com/logo.png');
    expect(doc).not.toContain('<script>');
  });

  it('renderMarkdown escapes quotes in code fence language attribute', () => {
    const html = renderMarkdown('```js" style="color:red\nconst a = 1;\n```');
    expect(html).toContain('class="language-js&quot; style=&quot;color:red"');
    expect(html).not.toContain('style="color:red"');
  });
});
