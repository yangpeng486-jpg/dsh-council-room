/**
 * 轻量、安全的 Markdown 渲染器。
 * 先对全部输入做 HTML 转义，再套用有限的 Markdown 语法，因此模型输出中的
 * 原始 HTML / 脚本不会被执行。不渲染外部链接，避免 javascript: 等协议。
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function inline(s) {
  return s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s).,，。；;!?！？）)]|$)/g, '$1<em>$2</em>');
}

function renderBlocks(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let list = null;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    html.push(`<p>${inline(escapeHtml(para.join('\n'))).replace(/\n/g, '<br>')}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) { html.push(`</${list}>`); list = null; }
  };

  for (const line of lines) {
    if (!line.trim()) { flushPara(); closeList(); continue; }

    const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (heading) {
      flushPara(); closeList();
      const level = Math.min(4, heading[1].length);
      html.push(`<h${level}>${inline(escapeHtml(heading[2]))}</h${level}>`);
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      flushPara(); closeList(); html.push('<hr>'); continue;
    }

    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushPara(); closeList();
      html.push(`<blockquote>${inline(escapeHtml(quote[1]))}</blockquote>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*+•]\s+(.+)$/);
    if (bullet) {
      flushPara();
      if (list !== 'ul') { closeList(); html.push('<ul>'); list = 'ul'; }
      html.push(`<li>${inline(escapeHtml(bullet[1]))}</li>`);
      continue;
    }

    const ordered = line.match(/^\s*(\d{1,2})[.)、]\s+(.+)$/);
    if (ordered) {
      flushPara();
      if (list !== 'ol') { closeList(); html.push('<ol>'); list = 'ol'; }
      html.push(`<li>${inline(escapeHtml(ordered[2]))}</li>`);
      continue;
    }

    if (list) {
      // 列表后的续行：先关闭列表，作为普通段落处理
      closeList();
    }
    para.push(line);
  }
  flushPara();
  closeList();
  return html.join('');
}

export function renderMarkdown(input) {
  const text = String(input ?? '');
  if (!text.trim()) return '';
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map((part) => {
    if (!part) return '';
    if (part.startsWith('```') && part.endsWith('```')) {
      const body = part.slice(3, -3).replace(/^[^\n]*\n/, '');
      return `<pre class="md-code"><code>${escapeHtml(body)}</code></pre>`;
    }
    return renderBlocks(part);
  }).join('');
}
