/**
 * dsh-doclib-plugin — Markdown helpers (dependency-free).
 *
 *  - markdownToHtml(text): parse a practical Markdown subset (ATX headings, paragraphs,
 *    emphasis, inline code, fenced code, blockquotes, ordered/unordered lists, GFM tables,
 *    links, autolinks, images, horizontal rules, YAML front matter ignored) into the document
 *    library's HTML subset.
 *  - htmlToMarkdown(html): serialize library HTML back into Markdown for `.md` export.
 *
 * Output of markdownToHtml is meant to be passed through sanitizeDocHtml before storage.
 */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC_MAP[c])
}

function decodeEntities(str) {
  return String(str == null ? '' : str).replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/g, (m, hex, dec, name) => {
    if (hex) { const cp = parseInt(hex, 16); return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '' }
    if (dec) { const cp = parseInt(dec, 10); return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '' }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[name] || m
  })
}

function safeMdHref(href) {
  const s = String(href || '').trim()
  if (!s) return ''
  if (/^(?:https?:\/\/|mailto:|#)/i.test(s)) return s
  return ''
}

/* ============================ Markdown → HTML ============================ */

function refHref(refs, label) {
  if (!refs) return ''
  const k = String(label || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return refs.get(k) || ''
}

/** Inline markup: escapes HTML, keeps links/images/code/emphasis. `refs` resolves reference-style links. */
export function inlineMd(raw, refs) {
  const tokens = []
  const put = html => { tokens.push(html); return '\u0000' + (tokens.length - 1) + '\u0000' }
  let s = decodeEntities(String(raw == null ? '' : raw)).replace(/\u0000/g, '')
  // backslash escapes
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!>~|^])/g, (m, ch) => put(escHtml(ch)))
  // inline code
  s = s.replace(/`+([^`]+?)`+/g, (m, code) => put('<code>' + escHtml(code) + '</code>'))
  // images (inline)
  s = s.replace(/!\[([^\]]*)\]\(\s*<?((?:[^()<>\s]|\([^()]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (m, alt, src) => {
    if (/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(src) && src.length <= 3_000_000) {
      return put('<img src="' + escHtml(src) + '" alt="' + escHtml(alt) + '">')
    }
    const link = safeMdHref(src)
    if (link) return put('<a href="' + escHtml(link) + '">' + escHtml(alt || '图片') + '</a>')
    return put(escHtml(alt || ''))
  })
  // images (reference style: ![alt][id] or ![alt][])
  s = s.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (m, alt, ref) => {
    const src = refHref(refs, ref || alt)
    if (!src) return '![' + inlineMd(alt, refs) + '][' + escHtml(ref) + ']'
    if (/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(src) && src.length <= 3_000_000) {
      return put('<img src="' + escHtml(src) + '" alt="' + escHtml(alt) + '">')
    }
    const link = safeMdHref(src)
    if (link) return put('<a href="' + escHtml(link) + '">' + escHtml(alt || '图片') + '</a>')
    return put(escHtml(alt || ''))
  })
  // links (inline)
  s = s.replace(/\[([^\]]+)\]\(\s*<?((?:[^()<>\s]|\([^()]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (m, label, href) => {
    const link = safeMdHref(href)
    return put(link ? '<a href="' + escHtml(link) + '">' + inlineMd(label, refs) + '</a>' : inlineMd(label, refs))
  })
  // links (reference style: [text][id], [text][], and shortcut [id] when defined)
  s = s.replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (m, label, ref) => {
    const href = refHref(refs, ref || label)
    if (!href) return '[' + inlineMd(label, refs) + '][' + escHtml(ref) + ']'
    const link = safeMdHref(href)
    return link ? put('<a href="' + escHtml(link) + '">' + inlineMd(label, refs) + '</a>') : inlineMd(label, refs)
  })
  if (refs && refs.size) {
    s = s.replace(/\[([^\[\]\n]+)\]/g, (m, label) => {
      const href = refHref(refs, label)
      if (!href) return m
      const link = safeMdHref(href)
      return link ? put('<a href="' + escHtml(link) + '">' + inlineMd(label, refs) + '</a>') : inlineMd(label, refs)
    })
  }
  // autolinks: <https://...>
  s = s.replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, (m, href) => put('<a href="' + escHtml(href) + '">' + escHtml(href) + '</a>'))
  // escape remaining html
  s = escHtml(s)
  // bare URLs (GFM autolink extension)
  s = s.replace(/(^|[\s(（「"'>])(https?:\/\/[^\s<>"'）)」]+)/g, (m, pre, url) => {
    let trail = ''
    while (/[.,;:!?。，；：！？]$/.test(url)) { trail = url.slice(-1) + trail; url = url.slice(0, -1) }
    while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) { trail = ')' + trail; url = url.slice(0, -1) }
    if (!url) return m
    return pre + put('<a href="' + url + '">' + url + '</a>') + trail
  })
  // emphasis
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
  s = s.replace(/(^|[^~])~(?=\S)([^~\n]*?\S)~(?!~)/g, '$1<sub>$2</sub>')
  s = s.replace(/(^|[^\^])\^(?=\S)([^\^\n]*?\S)\^(?!\^)/g, '$1<sup>$2</sup>')
  s = s.replace(/(^|[^*])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
  s = s.replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, '$1<em>$2</em>')
  // restore placeholders
  s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => tokens[+i] || '')
  return s
}

function isTableSeparator(line) {
  if (!line || !line.includes('|')) return false
  const cells = splitTableRow(line)
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()))
}

function splitTableRow(line) {
  let t = String(line || '').trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim())
}

function isTableStart(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && isTableSeparator(lines[i + 1])
}

function matchListItem(line, ordered) {
  const m = ordered ? /^( *)(\d+)[.)]\s+(.*)$/.exec(line) : /^( *)([-*+])\s+(.*)$/.exec(line)
  return m ? { indent: m[1].length, marker: m[2], text: m[3] } : null
}

function isFenceStart(line) { return /^ {0,3}(`{3,}|~{3,})/.test(line) }

function isBlockStartLine(line) {
  return /^ {0,3}(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(line) || /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line) || isFenceStart(line)
}

function renderList(lines, start, ordered, refs) {
  const items = []
  let i = start
  const first = matchListItem(lines[start], ordered)
  const baseIndent = first ? first.indent : 0
  while (i < lines.length) {
    // tolerate blank lines between same-level items (loose list)
    while (i < lines.length && !lines[i].trim()) {
      let k = i + 1
      while (k < lines.length && !lines[k].trim()) k++
      const nx = k < lines.length ? matchListItem(lines[k], ordered) : null
      if (nx && nx.indent === baseIndent) i = k
      else break
    }
    if (i >= lines.length) break
    const item = matchListItem(lines[i], ordered)
    if (!item || item.indent !== baseIndent) break
    const contentLines = [item.text]
    i++
    while (i < lines.length) {
      const ln = lines[i]
      if (!ln.trim()) {
        let k = i + 1
        while (k < lines.length && !lines[k].trim()) k++
        if (k >= lines.length) break
        const nextLn = lines[k]
        const same = matchListItem(nextLn, ordered)
        const ind = (nextLn.match(/^ */) || [''])[0].length
        if ((same && same.indent === baseIndent) || ind > baseIndent) { i = k; continue }
        break
      }
      const same = matchListItem(ln, ordered)
      if (same && same.indent === baseIndent) break
      const other = matchListItem(ln, !ordered)
      if (other && other.indent === baseIndent) break
      const ind = (ln.match(/^ */) || [''])[0].length
      if (ind > baseIndent) {
        const strip = Math.min(ind, baseIndent + 4)
        contentLines.push(ln.slice(strip))
        i++
        continue
      }
      if (isBlockStartLine(ln)) break
      contentLines.push(ln.trim())
      i++
    }
    items.push(contentLines)
  }
  const lis = items.map(cl => {
    let head = cl[0] || ''
    const rest = cl.slice(1)
    // GitHub task list: "- [ ] todo" / "- [x] done"
    let taskMark = ''
    const task = /^\[([ xX])\]\s+(.*)$/.exec(head)
    if (task) { taskMark = task[1] === ' ' ? '☐ ' : '☑ '; head = task[2] }
    if (!rest.length) return '<li>' + taskMark + inlineMd(head, refs) + '</li>'
    const restMd = rest.join('\n')
    const hasNested = /^\s*(?:[-*+]|\d+[.)])\s+/m.test(restMd) || /^\s*(?:```|>)/m.test(restMd) || /^ {0,3}#{1,6}\s/m.test(restMd)
    if (hasNested) return '<li>' + taskMark + inlineMd(head, refs) + renderBlocks(rest, refs) + '</li>'
    return '<li>' + taskMark + [head].concat(rest).map(x => inlineMd(x, refs)).join('<br>') + '</li>'
  })
  const tag = ordered ? 'ol' : 'ul'
  return { html: '<' + tag + '>' + lis.join('') + '</' + tag + '>', next: i }
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/

function renderBlocks(lines, refs) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    let m
    // fenced code (keeps an optional info string as class="language-xx")
    if ((m = FENCE_RE.exec(line))) {
      const fenceChar = m[1][0]
      const lang = String(m[2] || '').toLowerCase().replace(/[^a-z0-9+#._-]/g, '').slice(0, 24)
      const closeRe = new RegExp('^ {0,3}' + (fenceChar === '`' ? '`{3,}' : '~{3,}') + '\\s*$')
      const buf = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) { buf.push(lines[i]); i++ }
      if (i < lines.length) i++
      out.push('<pre><code' + (lang ? ' class="language-' + lang + '"' : '') + '>' + escHtml(buf.join('\n')) + '</code></pre>')
      continue
    }
    // indented code block (4 spaces or a tab)
    if (/^(?: {4}|\t)/.test(line)) {
      const buf = []
      while (i < lines.length) {
        if (!lines[i].trim()) {
          let k = i + 1
          while (k < lines.length && !lines[k].trim()) k++
          if (k < lines.length && /^(?: {4}|\t)/.test(lines[k])) { buf.push(''); i++; continue }
          break
        }
        if (!/^(?: {4}|\t)/.test(lines[i])) break
        buf.push(lines[i].replace(/^(?: {4}|\t)/, ''))
        i++
      }
      while (buf.length && !buf[buf.length - 1]) buf.pop()
      out.push('<pre><code>' + escHtml(buf.join('\n')) + '</code></pre>')
      continue
    }
    // ATX heading
    if ((m = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
      const lvl = Math.min(6, m[1].length)
      out.push('<h' + lvl + '>' + inlineMd(m[2], refs) + '</h' + lvl + '>')
      i++
      continue
    }
    // Setext heading: "Title" followed by === or ---
    if (i + 1 < lines.length && !isBlockStartLine(line) && !isTableStart(lines, i) && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1])) {
      const lvl = lines[i + 1].trim()[0] === '=' ? 1 : 2
      out.push('<h' + lvl + '>' + inlineMd(line.trim(), refs) + '</h' + lvl + '>')
      i += 2
      continue
    }
    // horizontal rule
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue }
    // blockquote
    if (/^ {0,3}>\s?/.test(line)) {
      const buf = []
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^ {0,3}>\s?/, ''))
        i++
      }
      const inner = renderBlocks(buf, refs)
      out.push('<blockquote>' + (inner || '<p><br></p>') + '</blockquote>')
      continue
    }
    // GFM table
    if (isTableStart(lines, i)) {
      const head = splitTableRow(line)
      const aligns = splitTableRow(lines[i + 1]).map(c => {
        const t = c.trim()
        if (/^:.*:$/.test(t)) return 'center'
        if (/^:/.test(t)) return 'left'
        if (/:$/.test(t)) return 'right'
        return ''
      })
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitTableRow(lines[i])); i++ }
      const alignAttr = k => aligns[k] ? ' style="text-align:' + aligns[k] + '"' : ''
      let html = '<table><thead><tr>' + head.map((h, k) => '<th' + alignAttr(k) + '>' + inlineMd(h, refs) + '</th>').join('') + '</tr></thead>'
      if (rows.length) {
        html += '<tbody>' + rows.map(r => '<tr>' + head.map((_, k) => '<td' + alignAttr(k) + '>' + inlineMd(r[k] || '', refs) + '</td>').join('') + '</tr>').join('') + '</tbody>'
      }
      html += '</table>'
      out.push(html)
      continue
    }
    // list
    if (/^ {0,3}(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^ {0,3}\d+[.)]\s+/.test(line)
      const r = renderList(lines, i, ordered, refs)
      out.push(r.html)
      i = r.next
      continue
    }
    // paragraph (consecutive non-blank lines that are not block starts)
    const buf = []
    while (i < lines.length && lines[i].trim() && !isBlockStartLine(lines[i]) && !isTableStart(lines, i) && !/^(?: {4}|\t)/.test(lines[i])) {
      buf.push(lines[i].trim())
      i++
    }
    if (!buf.length) { buf.push(line.trim()); i++ }
    out.push('<p>' + buf.map(x => inlineMd(x, refs)).join('<br>') + '</p>')
  }
  return out.join('\n')
}

function collectRefs(lines) {
  const refs = new Map()
  const out = []
  let fence = null
  for (const line of lines) {
    const f = FENCE_RE.exec(line)
    if (f) {
      const ch = f[1][0]
      if (!fence) fence = ch
      else if (fence === ch && !f[2]) fence = null
      out.push(line)
      continue
    }
    if (fence) { out.push(line); continue }
    const m = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/.exec(line)
    if (m) {
      const label = m[1].trim().toLowerCase().replace(/\s+/g, ' ')
      if (!refs.has(label)) refs.set(label, m[2] || m[3] || '')
      out.push('')
    } else out.push(line)
  }
  return { refs, lines: out }
}

export function markdownToHtml(input) {
  let src = String(input == null ? '' : input).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  // drop YAML front matter
  src = src.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
  const { refs, lines } = collectRefs(src.split('\n'))
  return renderBlocks(lines, refs).trim()
}

/* ============================ HTML → Markdown ============================ */

function parseAttrs(text) {
  const attrs = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
  let m
  while ((m = re.exec(String(text || '')))) attrs[m[1].toLowerCase()] = decodeEntities(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4])
  return attrs
}

function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g
  let m
  while ((m = re.exec(String(html || '')))) {
    if (m[4] != null) {
      stack[stack.length - 1].children.push({ tag: '#text', text: decodeEntities(m[4]) })
      continue
    }
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    if (closing) {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === tag) { stack.length = k; break }
      }
      continue
    }
    const node = { tag, attrs: parseAttrs(m[3] || ''), children: [] }
    stack[stack.length - 1].children.push(node)
    if (!/^(?:br|hr|img)$/.test(tag) && !/\/\s*$/.test(m[3] || '')) stack.push(node)
  }
  return root
}

function escapeMdText(text) {
  return String(text == null ? '' : text).replace(/([\\`*_\[\]~^])/g, '\\$1')
}

function rawText(node) {
  if (node.tag === '#text') return node.text
  return (node.children || []).map(rawText).join('')
}

function mdInline(node) {
  if (!node) return ''
  if (node.tag === '#text') return escapeMdText(node.text)
  const inner = () => (node.children || []).map(mdInline).join('')
  switch (node.tag) {
    case 'br': return '\n'
    case 'strong': case 'b': { const t = inner(); return t ? '**' + t + '**' : '' }
    case 'em': case 'i': { const t = inner(); return t ? '*' + t + '*' : '' }
    case 's': case 'strike': case 'del': { const t = inner(); return t ? '~~' + t + '~~' : '' }
    case 'u': { const t = inner(); return t ? '<u>' + t + '</u>' : '' }
    case 'sub': { const t = inner(); return t ? '~' + t + '~' : '' }
    case 'sup': { const t = inner(); return t ? '^' + t + '^' : '' }
    case 'code': return '`' + rawText(node).replace(/`/g, '\\`') + '`'
    case 'a': {
      const label = inner() || escapeMdText(node.attrs.href || '')
      const href = node.attrs.href || ''
      return href ? '[' + label + '](' + href + ')' : label
    }
    case 'img': {
      const alt = escapeMdText(node.attrs.alt || '')
      const src = node.attrs.src || ''
      return src ? '![' + alt + '](' + src + ')' : alt
    }
    default: return inner()
  }
}

function mdList(node, depth) {
  const ordered = node.tag === 'ol'
  const pad = '  '.repeat(depth || 0)
  const out = []
  let idx = 1
  for (const li of (node.children || []).filter(c => c.tag === 'li')) {
    let inlinePart = ''
    let nested = ''
    for (const ch of (li.children || [])) {
      if (ch.tag === 'ul' || ch.tag === 'ol') nested += mdList(ch, (depth || 0) + 1)
      else if (ch.tag === 'table' || ch.tag === 'pre' || ch.tag === 'blockquote') nested += mdBlocks([ch], depth || 0)
      else if (ch.tag === 'p' || ch.tag === 'div') {
        const t = (ch.children || []).map(mdInline).join('').trim()
        if (t) inlinePart += (inlinePart ? '\n' : '') + t
        else nested += mdBlocks(ch.children, (depth || 0) + 1)
      } else if (ch.tag === '#text') {
        if (ch.text.trim()) inlinePart += escapeMdText(ch.text.trim())
      } else inlinePart += mdInline(ch)
    }
    let marker = ordered ? (idx++) + '. ' : '- '
    let body = inlinePart || ''
    if (!ordered) {
      // task list items are stored with a ☐ / ☑ prefix in the document HTML
      if (/^☐\s*/.test(body)) { marker = '- [ ] '; body = body.replace(/^☐\s*/, '') }
      else if (/^☑\s*/.test(body)) { marker = '- [x] '; body = body.replace(/^☑\s*/, '') }
    }
    const contPad = pad + ' '.repeat(marker.length)
    const lines = body.split('\n')
    out.push(pad + marker + (lines[0] || ''))
    for (let k = 1; k < lines.length; k++) out.push(contPad + lines[k])
    if (nested) {
      for (const nl of nested.replace(/\n+$/, '').split('\n')) out.push(nl ? contPad + nl : '')
    }
  }
  return out.join('\n')
}

function collectRows(node, out = []) {
  for (const ch of (node.children || [])) {
    if (ch.tag === 'tr') out.push(ch)
    else if (ch.tag === 'thead' || ch.tag === 'tbody' || ch.tag === 'tfoot') collectRows(ch, out)
  }
  return out
}

function cellAlign(node) {
  const m = /text-align\s*:\s*(left|center|right)/i.exec(String((node.attrs || {}).style || ''))
  return m ? m[1].toLowerCase() : ''
}

function mdTable(node) {
  const rows = collectRows(node)
  if (!rows.length) return ''
  const cellsOf = tr => (tr.children || []).filter(c => c.tag === 'th' || c.tag === 'td')
  const cellText = c => (c.children || []).map(mdInline).join('').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
  const matrix = rows.map(tr => cellsOf(tr).map(cellText))
  const width = Math.max(...matrix.map(r => r.length), 1)
  const padRow = r => { const x = r.slice(); while (x.length < width) x.push(''); return x }
  const head = padRow(matrix[0])
  const aligns = cellsOf(rows[0]).map(cellAlign)
  const body = matrix.slice(1).map(padRow)
  const sep = head.map((_, k) => {
    const a = aligns[k] || ''
    if (a === 'center') return ':---:'
    if (a === 'right') return '---:'
    if (a === 'left') return ':---'
    return '---'
  })
  const lines = ['| ' + head.join(' | ') + ' |', '| ' + sep.join(' | ') + ' |']
  for (const r of body) lines.push('| ' + r.join(' | ') + ' |')
  return lines.join('\n')
}

function mdBlocks(nodes, depth) {
  let out = ''
  const arr = nodes || []
  for (let idx = 0; idx < arr.length; idx++) {
    const node = arr[idx]
    if (node.tag === '#text') {
      const t = node.text.replace(/\s+/g, ' ').trim()
      if (t) out += escapeMdText(t) + '\n\n'
      continue
    }
    switch (node.tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const lvl = Number(node.tag[1])
        const t = (node.children || []).map(mdInline).join('').trim()
        if (t) out += '#'.repeat(lvl) + ' ' + t + '\n\n'
        break
      }
      case 'p': {
        const t = (node.children || []).map(mdInline).join('').replace(/^\n+|\n+$/g, '').trim()
        if (t) out += t + '\n\n'
        break
      }
      case 'div': case 'section': case 'article':
        out += mdBlocks(node.children, depth)
        break
      case 'blockquote': {
        const inner = mdBlocks(node.children, depth).trim()
        if (inner) out += inner.split('\n').map(l => (l ? '> ' + l : '>')).join('\n') + '\n\n'
        break
      }
      case 'pre': {
        const code = rawText(node).replace(/\n+$/, '')
        const codeChild = (node.children || []).find(c => c.tag === 'code')
        const pick = n => {
          const m = /language-([a-z0-9+#._-]+)/i.exec(String((n && n.attrs && n.attrs.class) || ''))
          return m ? m[1].toLowerCase() : ''
        }
        const lang = pick(node) || pick(codeChild)
        out += '```' + lang + '\n' + code + '\n```\n\n'
        break
      }
      case 'hr': out += '---\n\n'; break
      case 'ul': case 'ol': out += mdList(node, depth || 0) + '\n\n'; break
      case 'table': { const t = mdTable(node); if (t) out += t + '\n\n'; break }
      case 'br': break
      default: {
        // inline element sitting at block level
        const hasBlockChild = (node.children || []).some(c => /^(?:p|div|h[1-6]|ul|ol|table|blockquote|pre|hr)$/.test(c.tag))
        if (hasBlockChild) out += mdBlocks(node.children, depth)
        else {
          const t = mdInline(node).trim()
          if (t) out += t + '\n\n'
        }
      }
    }
  }
  return out
}

export function htmlToMarkdown(html) {
  const root = parseHtml(html)
  return mdBlocks(root.children, 0).replace(/\n{3,}/g, '\n\n').trim() + '\n'
}
