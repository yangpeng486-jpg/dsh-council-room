import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderMarkdown } from '../public/markdown.js';

test('markdown escapes raw HTML and dangerous scripts', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n**bold** <img src=x onerror=alert(2)>');
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<strong>bold</strong>'));
});

test('markdown renders headings, lists, code fences and blockquotes', () => {
  const html = renderMarkdown('# Title\n\n- item 1\n- item 2\n\n> quote\n\n```js\nconst x = 1 < 2\n```');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<ul><li>item 1<\/li><li>item 2<\/li><\/ul>/);
  assert.match(html, /<blockquote>quote<\/blockquote>/);
  assert.match(html, /<pre class="md-code"><code>const x = 1 &lt; 2/);
});

test('escapeHtml handles quotes for attributes', () => {
  assert.equal(escapeHtml(`a"b'c<d>&`), 'a&quot;b&#39;c&lt;d&gt;&amp;');
});
