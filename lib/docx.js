/**
 * HTML → .docx (WordprocessingML) converter for the document library.
 *
 * The editor stores a small, sanitized HTML subset (headings, paragraphs, inline
 * formatting, lists, quotes, rules, links, tables and data-URL images). This module
 * walks that subset and emits a real OOXML package (zipped with JSZip) that Word /
 * WPS / LibreOffice open natively and mammoth can read back.
 *
 * It is deliberately dependency-light (only jszip) and works on Node without a DOM.
 */
import JSZip from 'jszip'

const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/* ------------------------------ small helpers ------------------------------ */

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

function decodeEntities(str) {
  return String(str == null ? '' : str).replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]*));?/g, (m, hex, dec, name) => {
    if (hex) {
      const cp = parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    if (dec) {
      const cp = parseInt(dec, 10)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }
    const k = String(name || '').toLowerCase()
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, k) ? NAMED_ENTITIES[k] : m
  })
}

/** Strip control characters that are illegal in XML 1.0 (keep tab/LF/CR). */
function cleanText(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
}

function xmlText(s) {
  return cleanText(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
}

function xmlAttr(s) {
  return cleanText(s).replace(/[\r\n\t]/g, ' ').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)) }

/* ------------------------------ tiny HTML parser ------------------------------ */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'area', 'base', 'col', 'embed', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'blockquote', 'ul', 'ol', 'li', 'hr', 'pre', 'table'])

function parseAttrs(attrText) {
  const attrs = {}
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  while ((m = re.exec(attrText || ''))) {
    const name = m[1].toLowerCase()
    const raw = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : ''
    attrs[name] = decodeEntities(raw)
  }
  return attrs
}

/** Parse an HTML fragment (as produced by the host sanitizer) into a simple node tree. */
export function parseHtml(html) {
  const root = { type: 'element', tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  const s = String(html == null ? '' : html)
  const n = s.length
  let i = 0
  const pushText = text => { if (text) stack[stack.length - 1].children.push({ type: 'text', text: decodeEntities(text) }) }
  while (i < n) {
    const lt = s.indexOf('<', i)
    if (lt < 0) { pushText(s.slice(i)); break }
    if (lt > i) pushText(s.slice(i, lt))
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      i = end < 0 ? n : end + 3
      continue
    }
    const m = /^<(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/.exec(s.slice(lt))
    if (!m) { pushText('<'); i = lt + 1; continue }
    const [whole, slash, rawName] = m
    const tag = rawName.toLowerCase()
    i = lt + whole.length
    if (slash) {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === tag) { stack.length = k; break }
      }
      continue
    }
    const selfClose = /\/\s*>$/.test(whole)
    let attrText = m[3] || ''
    if (selfClose) attrText = attrText.replace(/\/\s*$/, '')
    const el = { type: 'element', tag, attrs: parseAttrs(attrText), children: [] }
    stack[stack.length - 1].children.push(el)
    if (!VOID_TAGS.has(tag) && !selfClose) stack.push(el)
  }
  return root
}

/* ------------------------------ CSS value parsing ------------------------------ */

function parseStyle(style) {
  const out = {}
  for (const decl of String(style || '').split(';')) {
    const i = decl.indexOf(':')
    if (i < 0) continue
    const k = decl.slice(0, i).trim().toLowerCase()
    const v = decl.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

function cssColorToHex(v) {
  const s = String(v || '').trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(s)
  if (m) return m[1].split('').map(c => c + c).join('').toUpperCase()
  m = /^#([0-9a-f]{6})$/.exec(s)
  if (m) return m[1].toUpperCase()
  m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/.exec(s)
  if (m) return [1, 2, 3].map(i => clamp(parseInt(m[i], 10), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase()
  return null
}

/** CSS font-size → Word half-points (w:sz). */
function cssFontSizeToHalfPoints(v) {
  const s = String(v || '').trim().toLowerCase()
  const keyword = { 'xx-small': 14, 'x-small': 16, small: 20, medium: 24, large: 28, 'x-large': 36, 'xx-large': 48 }
  if (keyword[s]) return keyword[s]
  const m = /^([\d.]+)(px|pt|em|rem|%)?$/.exec(s)
  if (!m) return null
  const n = parseFloat(m[1])
  if (!Number.isFinite(n) || n <= 0) return null
  const unit = m[2] || 'px'
  let pt
  if (unit === 'px') pt = n * 0.75
  else if (unit === 'pt') pt = n
  else if (unit === 'em' || unit === 'rem') pt = n * 12
  else if (unit === '%') pt = n * 0.12
  else return null
  return clamp(Math.round(pt * 2), 8, 144)
}

const FONT_ALIASES = {
  simsun: '宋体', '宋体': '宋体', nsimsun: '新宋体', '新宋体': '新宋体',
  simhei: '黑体', '黑体': '黑体', fangsong: '仿宋', '仿宋': '仿宋',
  kaiti: '楷体', '楷体': '楷体', 'microsoft yahei': '微软雅黑', '微软雅黑': '微软雅黑',
  'microsoft jhenghei': '微软正黑体', dengxian: '等线', '等线': '等线',
  consolas: 'Consolas', 'courier new': 'Courier New', courier: 'Courier New',
  arial: 'Arial', helvetica: 'Arial', 'times new roman': 'Times New Roman', times: 'Times New Roman',
  georgia: 'Georgia', calibri: 'Calibri', 'segoe ui': 'Segoe UI', verdana: 'Verdana', tahoma: 'Tahoma',
}

function parseFontFamily(v) {
  const raw = String(v || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '')
  if (!raw) return null
  const key = raw.toLowerCase()
  const eastAsia = FONT_ALIASES[key] || raw
  const ascii = FONT_ALIASES[key] ? raw : raw
  return { ascii, eastAsia, display: eastAsia }
}

function normAlign(v) {
  const s = String(v || '').trim().toLowerCase()
  if (s === 'center') return 'center'
  if (s === 'right' || s === 'end') return 'right'
  if (s === 'justify') return 'both'
  return null
}

/* ------------------------------ image handling ------------------------------ */

function imageInfo(buf, mime) {
  try {
    if (mime === 'png' && buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (mime === 'gif' && buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    }
    if (mime === 'jpeg' && buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let p = 2
      while (p + 9 < buf.length) {
        if (buf[p] !== 0xff) { p++; continue }
        const marker = buf[p + 1]
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue }
        const len = buf.readUInt16BE(p + 2)
        if (len < 2) break
        const isSOF = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
        if (isSOF && p + 9 <= buf.length) return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) }
        p += 2 + len
      }
    }
  } catch {}
  return null
}

const MAX_EMBEDDED_IMAGE_BYTES = 3_000_000
const EMU_PER_PX = 9525
const MAX_IMAGE_CX = 5_040_000 // 14 cm
const MAX_IMAGE_CY = 6_840_000 // 19 cm

/* ------------------------------ converter ------------------------------ */

function rPrXml(f) {
  let s = ''
  if (f.font) {
    const a = xmlAttr(f.font.ascii)
    const e = xmlAttr(f.font.eastAsia)
    s += `<w:rFonts w:ascii="${a}" w:hAnsi="${a}" w:eastAsia="${e}" w:cs="${a}"/>`
  }
  if (f.bold) s += '<w:b/><w:bCs/>'
  if (f.italic) s += '<w:i/><w:iCs/>'
  if (f.underline) s += '<w:u w:val="single"/>'
  if (f.strike) s += '<w:strike/>'
  if (f.vertAlign) s += `<w:vertAlign w:val="${f.vertAlign}"/>`
  if (f.color) s += `<w:color w:val="${f.color}"/>`
  if (f.bg) s += `<w:shd w:val="clear" w:color="auto" w:fill="${f.bg}"/>`
  if (f.size) s += `<w:sz w:val="${f.size}"/><w:szCs w:val="${f.size}"/>`
  return s ? `<w:rPr>${s}</w:rPr>` : ''
}

function textRunsXml(text, f) {
  const lines = cleanText(text).replace(/\r\n?/g, '\n').split('\n')
  const rPr = rPrXml(f)
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) out += `<w:r>${rPr}<w:br/></w:r>`
    if (lines[i] !== '') out += `<w:r>${rPr}<w:t xml:space="preserve">${xmlText(lines[i])}</w:t></w:r>`
  }
  return out
}

/** Apply tag semantics + inline style on top of the inherited run format. */
function inheritFormat(tag, attrs, fmt) {
  const f = { ...fmt }
  if (tag === 'b' || tag === 'strong') f.bold = true
  else if (tag === 'i' || tag === 'em') f.italic = true
  else if (tag === 'u' || tag === 'ins') f.underline = true
  else if (tag === 's' || tag === 'strike' || tag === 'del') f.strike = true
  else if (tag === 'sub') f.vertAlign = 'subscript'
  else if (tag === 'sup') f.vertAlign = 'superscript'
  else if (tag === 'code') { f.mono = true; f.size = f.size || 21 }
  const style = parseStyle(attrs && attrs.style)
  if (style['font-weight']) {
    const w = style['font-weight'].toLowerCase()
    if (w === 'bold' || w === 'bolder' || Number(w) >= 600) f.bold = true
    else if (w === 'normal' || w === 'lighter' || (Number.isFinite(Number(w)) && Number(w) <= 500)) f.bold = false
  }
  if (style['font-style']) {
    const s = style['font-style'].toLowerCase()
    if (s === 'italic' || s === 'oblique') f.italic = true
    else if (s === 'normal') f.italic = false
  }
  const deco = style['text-decoration-line'] || style['text-decoration']
  if (deco) {
    if (/underline/.test(deco)) f.underline = true
    if (/line-through/.test(deco)) f.strike = true
  }
  if (style['vertical-align']) {
    const va = style['vertical-align'].toLowerCase()
    if (va === 'super') f.vertAlign = 'superscript'
    else if (va === 'sub') f.vertAlign = 'subscript'
  }
  if (style.color) { const c = cssColorToHex(style.color); if (c) f.color = c }
  if (style['background-color']) { const c = cssColorToHex(style['background-color']); if (c) f.bg = c }
  if (style['font-size']) { const hp = cssFontSizeToHalfPoints(style['font-size']); if (hp) f.size = hp }
  if (style['font-family']) { const fn = parseFontFamily(style['font-family']); if (fn) f.font = fn }
  if (f.mono && !(style['font-family'])) f.font = { ascii: 'Consolas', eastAsia: '宋体', display: 'Consolas' }
  return f
}

function pPrXml(p) {
  let s = ''
  if (p.style) s += `<w:pStyle w:val="${p.style}"/>`
  if (p.keepNext) s += '<w:keepNext/>'
  if (p.numId) s += `<w:numPr><w:ilvl w:val="${p.ilvl || 0}"/><w:numId w:val="${p.numId}"/></w:numPr>`
  if (p.borderBottom) s += `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${p.borderBottom}"/></w:pBdr>`
  if (p.shd) s += `<w:shd w:val="clear" w:color="auto" w:fill="${p.shd}"/>`
  if (p.line != null || p.after != null || p.before != null) {
    let sp = ''
    if (p.before != null) sp += ` w:before="${p.before}"`
    if (p.after != null) sp += ` w:after="${p.after}"`
    if (p.line != null) sp += ` w:line="${p.line}" w:lineRule="auto"`
    s += `<w:spacing${sp}/>`
  }
  const ind = []
  if (p.left != null) ind.push(`w:left="${p.left}"`)
  if (p.right != null) ind.push(`w:right="${p.right}"`)
  if (p.firstLine != null) ind.push(`w:firstLine="${p.firstLine}"`)
  if (p.hanging != null) ind.push(`w:hanging="${p.hanging}"`)
  if (ind.length) s += `<w:ind ${ind.join(' ')}/>`
  if (p.align) s += `<w:jc w:val="${p.align}"/>`
  if (p.outlineLvl != null) s += `<w:outlineLvl w:val="${p.outlineLvl}"/>`
  return s ? `<w:pPr>${s}</w:pPr>` : ''
}

function lineFromLh(lh) {
  const n = parseFloat(lh)
  if (!Number.isFinite(n) || n <= 0) return 456
  return clamp(Math.round(n * 240), 240, 600)
}

function marginTwips(name) {
  if (name === 'narrow') return { top: 720, right: 720, bottom: 720, left: 720 }
  if (name === 'wide') return { top: 1440, right: 2880, bottom: 1440, left: 2880 }
  return { top: 1440, right: 1800, bottom: 1440, left: 1800 }
}

/**
 * Convert a sanitized document HTML fragment into a .docx buffer.
 * @param {{ html?: string, title?: string, options?: { indent?: boolean, lh?: string, margin?: string } }} input
 * @returns {Promise<{ buffer: Buffer, filename: string, warnings: string[] }>}
 */
export async function htmlToDocx(input = {}) {
  const html = String(input.html || '')
  const title = String(input.title || '文档').trim() || '文档'
  const opt = input.options && typeof input.options === 'object' ? input.options : {}
  const warnings = []
  const margins = marginTwips(opt.margin)
  const PAGE_W = 11906
  const PAGE_H = 16838
  const contentTwips = PAGE_W - margins.left - margins.right
  const line = lineFromLh(opt.lh)
  const indentBody = opt.indent !== false

  const tree = parseHtml(html)
  const ctx = {
    rels: [
      { id: 'rId1', type: 'styles', target: 'styles.xml' },
      { id: 'rId2', type: 'numbering', target: 'numbering.xml' },
    ],
    nextRel: 3,
    media: [], // { path, buf, mime, ext }
    imgSeq: 0,
    docPrSeq: 0,
    linkTargets: new Set(),
    addRel(type, target, external) {
      const id = 'rId' + (this.nextRel++)
      this.rels.push({ id, type, target, external: !!external })
      return id
    },
    nextDocPr() { return ++this.docPrSeq },
  }

  /* ---- inline rendering ---- */

  function imageRun(node) {
    const attrs = node.attrs || {}
    const m = /^data:image\/(png|jpeg|jpg|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(attrs.src || '').trim())
    if (!m) return ''
    const mime = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase()
    const ext = mime === 'jpeg' ? 'jpg' : mime
    let buf
    try { buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64') } catch { return '' }
    if (!buf.length) return ''
    if (buf.length > MAX_EMBEDDED_IMAGE_BYTES) { warnings.push('有一张图片超过 3 MB，已跳过'); return '' }
    const natural = imageInfo(buf, mime) || {}
    let w = parseInt(attrs.width, 10)
    let h = parseInt(attrs.height, 10)
    if (!Number.isFinite(w) || w <= 0) w = 0
    if (!Number.isFinite(h) || h <= 0) h = 0
    if (!w && !h) {
      w = Math.min(natural.width || 480, 480)
      h = natural.width ? Math.round(w * (natural.height / natural.width)) : Math.round(w * 0.66)
    } else if (w && !h) {
      h = natural.width ? Math.round(w * (natural.height / natural.width)) : Math.round(w * 0.66)
    } else if (!w && h) {
      w = natural.height ? Math.round(h * (natural.width / natural.height)) : Math.round(h * 1.5)
    }
    let cx = w * EMU_PER_PX
    let cy = h * EMU_PER_PX
    if (cx > MAX_IMAGE_CX) { const k = MAX_IMAGE_CX / cx; cx = MAX_IMAGE_CX; cy = Math.round(cy * k) }
    if (cy > MAX_IMAGE_CY) { const k = MAX_IMAGE_CY / cy; cy = Math.round(cy * k); cx = Math.round(cx * k) }
    const seq = ++ctx.imgSeq
    const fileName = `image${seq}.${ext}`
    ctx.media.push({ path: `word/media/${fileName}`, buf, mime, ext })
    const rid = ctx.addRel('image', `media/${fileName}`, false)
    const docPrId = ctx.nextDocPr()
    const alt = xmlAttr(attrs.alt || `图片 ${seq}`)
    return '<w:r><w:drawing>' +
      '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${docPrId}" name="图片 ${docPrId}" descr="${alt}"/>` +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${fileName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  }

  function hyperlinkXml(node, fmt) {
    const href = String((node.attrs || {}).href || '').trim()
    const linkFmt = { ...fmt, color: fmt.color || '0563C1', underline: true }
    const inner = collectRuns(node.children, linkFmt)
    if (!inner) return ''
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      const rid = ctx.addRel('hyperlink', href, true)
      return `<w:hyperlink r:id="${rid}" w:history="1">${inner}</w:hyperlink>`
    }
    return inner
  }

  function collectRuns(children, fmtBase) {
    const fmt = fmtBase || {}
    let out = ''
    for (const node of children || []) {
      if (node.type === 'text') { out += textRunsXml(node.text, fmt); continue }
      if (node.type !== 'element') continue
      const tag = node.tag
      if (tag === 'br') { out += `<w:r>${rPrXml(fmt)}<w:br/></w:r>`; continue }
      if (tag === 'img') { out += imageRun(node); continue }
      if (tag === 'a') { out += hyperlinkXml(node, fmt); continue }
      if (BLOCK_TAGS.has(tag) || tag === 'li') { out += collectRuns(node.children, fmt); continue }
      const nf = inheritFormat(tag, node.attrs || {}, fmt)
      out += collectRuns(node.children, nf)
    }
    return out
  }

  /* ---- block rendering ---- */

  function para(children, fmt, p) {
    const runs = collectRuns(children, fmt)
    return `<w:p>${pPrXml(p)}${runs}</w:p>`
  }

  function renderParagraph(node, opts = {}) {
    const attrs = node.attrs || {}
    const style = parseStyle(attrs.style)
    const cls = String(attrs.class || '')
    const align = normAlign(style['text-align'])
    const baseFmt = opts.baseFmt || {}
    if (/\bdoc-meta\b/.test(cls)) {
      return para(node.children, baseFmt, { style: 'Meta', align: align || 'center' })
    }
    const inCell = !!opts.inCell
    const quote = !!opts.quote
    const indentOff = /^(0|0px|0em|0pt)$/i.test(String(style['text-indent'] || '').trim())
    const p = {
      align,
      line: inCell ? 300 : line,
      after: inCell ? 0 : 120,
    }
    if (!inCell && !quote && indentBody && !indentOff && align !== 'center' && align !== 'right') p.firstLine = 480
    return para(node.children, baseFmt, p)
  }

  function renderHeading(node) {
    const level = Number(node.tag.slice(1))
    const align = normAlign(parseStyle((node.attrs || {}).style)['text-align'])
    return para(node.children, {}, { style: 'Heading' + level, align })
  }

  function renderHr() {
    return `<w:p>${pPrXml({ borderBottom: 'BFBFBF', after: 200, line: 240 })}</w:p>`
  }

  function renderPre(node) {
    const fmt = { mono: true, size: 20 }
    return para(node.children, fmt, { style: 'CodeBlock', line: 300, after: 160 })
  }

  function renderBlockquote(node) {
    let out = ''
    const hasBlocks = node.children.some(c => c.type === 'element' && (BLOCK_TAGS.has(c.tag)))
    if (!hasBlocks) {
      const runs = collectRuns(node.children, {})
      return `<w:p>${pPrXml({ style: 'Quote' })}${runs}</w:p>`
    }
    let buf = []
    const flush = () => {
      if (!buf.length) return
      if (buf.some(n => n.type === 'element' || (n.type === 'text' && n.text.trim()))) {
        out += `<w:p>${pPrXml({ style: 'Quote' })}${collectRuns(buf, {})}</w:p>`
      }
      buf = []
    }
    for (const child of node.children) {
      if (child.type === 'element' && (child.tag === 'p' || /^h[1-4]$/.test(child.tag))) {
        flush()
        const align = normAlign(parseStyle((child.attrs || {}).style)['text-align'])
        out += `<w:p>${pPrXml({ style: 'Quote', align })}${collectRuns(child.children, {})}</w:p>`
      } else if (child.type === 'element' && (child.tag === 'blockquote' || child.tag === 'ul' || child.tag === 'ol')) {
        flush()
        out += child.tag === 'blockquote' ? renderBlockquote(child) : renderList(child, 0)
      } else {
        buf.push(child)
      }
    }
    flush()
    return out
  }

  function renderList(node, depth) {
    const numId = node.tag === 'ol' ? 2 : 1
    let out = ''
    for (const child of node.children) {
      if (child.type !== 'element') continue
      if (child.tag === 'ul' || child.tag === 'ol') { out += renderList(child, depth + 1); continue }
      if (child.tag !== 'li') continue
      const inline = []
      const nested = []
      for (const c of child.children) {
        if (c.type === 'element' && (c.tag === 'ul' || c.tag === 'ol')) nested.push(c)
        else if (c.type === 'element' && c.tag === 'p') {
          for (const pc of c.children) {
            if (pc.type === 'element' && (pc.tag === 'ul' || pc.tag === 'ol')) nested.push(pc)
            else inline.push(pc)
          }
        } else inline.push(c)
      }
      out += `<w:p>${pPrXml({ style: 'ListParagraph', numId, ilvl: Math.min(depth, 8) })}${collectRuns(inline, {})}</w:p>`
      for (const n of nested) out += renderList(n, depth + 1)
    }
    return out
  }

  function renderTableCellContent(cell, baseFmt) {
    let out = ''
    let buf = []
    const flush = () => {
      if (!buf.length) return
      const runs = collectRuns(buf, baseFmt)
      out += `<w:p>${pPrXml({ after: 0, line: 300 })}${runs}</w:p>`
      buf = []
    }
    for (const c of cell.children) {
      if (c.type === 'element' && c.tag === 'p') {
        flush()
        const align = normAlign(parseStyle((c.attrs || {}).style)['text-align'])
        out += `<w:p>${pPrXml({ after: 0, line: 300, align })}${collectRuns(c.children, baseFmt)}</w:p>`
      } else if (c.type === 'element' && c.tag === 'div') {
        for (const cc of c.children) {
          buf.push(cc)
        }
      } else if (c.type === 'element' && (c.tag === 'ul' || c.tag === 'ol')) {
        flush()
        out += renderList(c, 0)
      } else if (c.type === 'element' && c.tag === 'blockquote') {
        flush()
        out += renderBlockquote(c)
      } else {
        buf.push(c)
      }
    }
    flush()
    return out
  }

  function renderTable(node) {
    const rows = []
    const collectRows = (n, inHeader) => {
      for (const c of n.children || []) {
        if (c.type !== 'element') continue
        if (c.tag === 'tr') {
          const cells = c.children.filter(x => x.type === 'element' && (x.tag === 'td' || x.tag === 'th'))
          rows.push({ node: c, header: inHeader || cells.some(x => x.tag === 'th') })
        } else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') {
          collectRows(c, inHeader || c.tag === 'thead')
        }
      }
    }
    collectRows(node, false)
    if (!rows.length) return ''
    const matrix = rows.map(r => r.node.children
      .filter(c => c.type === 'element' && (c.tag === 'td' || c.tag === 'th'))
      .map(cell => ({ node: cell, colspan: clamp(parseInt((cell.attrs || {}).colspan, 10) || 1, 1, 8) })))
    const cols = Math.max(1, ...matrix.map(r => r.reduce((a, c) => a + c.colspan, 0)))
    const colW = Math.max(600, Math.floor(contentTwips / cols))
    let xml = '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>' +
      '<w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`).join('') +
      '</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>' +
      '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
    xml += '<w:tblGrid>' + Array.from({ length: cols }, () => `<w:gridCol w:w="${colW}"/>`).join('') + '</w:tblGrid>'
    matrix.forEach((row, ri) => {
      xml += '<w:tr>'
      if (rows[ri].header) xml += '<w:trPr><w:tblHeader/></w:trPr>'
      let used = 0
      for (const cell of row) {
        const span = Math.min(cell.colspan, cols - used)
        if (span < 1) continue
        used += span
        const isHead = cell.node.tag === 'th'
        xml += '<w:tc><w:tcPr>' +
          `<w:tcW w:w="${colW * span}" w:type="dxa"/>` +
          (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
          (isHead ? '<w:shd w:val="clear" w:color="auto" w:fill="E8ECF4"/>' : '') +
          '<w:vAlign w:val="center"/></w:tcPr>'
        const inner = renderTableCellContent(cell.node, isHead ? { bold: true } : {})
        xml += inner || `<w:p>${pPrXml({ after: 0, line: 300 })}</w:p>`
        xml += '</w:tc>'
      }
      // pad short rows up to the grid
      while (used < cols) {
        xml += `<w:tc><w:tcPr><w:tcW w:w="${colW}" w:type="dxa"/></w:tcPr><w:p>${pPrXml({ after: 0, line: 300 })}</w:p></w:tc>`
        used++
      }
      xml += '</w:tr>'
    })
    xml += '</w:tbl>'
    return xml
  }

  function renderChildren(children, opts = {}) {
    let out = ''
    let buf = []
    const flush = () => {
      if (!buf.length) return
      const meaningful = buf.some(n => n.type === 'element' || (n.type === 'text' && n.text.trim()))
      if (meaningful) {
        const runs = collectRuns(buf, opts.baseFmt || {})
        out += `<w:p>${pPrXml({ line, after: 120, firstLine: (opts.inCell || !indentBody) ? null : 480 })}${runs}</w:p>`
      }
      buf = []
    }
    for (const node of children || []) {
      if (node.type === 'element' && BLOCK_TAGS.has(node.tag)) {
        flush()
        out += renderBlock(node, opts)
      } else {
        buf.push(node)
      }
    }
    flush()
    return out
  }

  function renderBlock(node, opts = {}) {
    const tag = node.tag
    if (tag === 'p') return renderParagraph(node, opts)
    if (/^h[1-6]$/.test(tag)) return renderHeading(node)
    if (tag === 'div') {
      const inner = renderChildren(node.children, opts)
      return inner
    }
    if (tag === 'blockquote') return renderBlockquote(node)
    if (tag === 'ul' || tag === 'ol') return renderList(node, 0)
    if (tag === 'li') return renderParagraph(node, opts)
    if (tag === 'hr') return renderHr()
    if (tag === 'pre') return renderPre(node)
    if (tag === 'table') return renderTable(node)
    return renderChildren([node], opts)
  }

  let bodyXml = renderChildren(tree.children, {})

  // Word likes a paragraph after a trailing table; also guarantees a non-empty body.
  if (!bodyXml.trim()) bodyXml = `<w:p>${pPrXml({ line, after: 120 })}</w:p>`
  if (/<\/w:tbl>\s*$/.test(bodyXml)) bodyXml += `<w:p>${pPrXml({ line, after: 120 })}</w:p>`

  const sectPr = `<w:sectPr><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/>` +
    `<w:pgMar w:top="${margins.top}" w:right="${margins.right}" w:bottom="${margins.bottom}" w:left="${margins.left}" w:header="851" w:footer="992" w:gutter="0"/>` +
    '<w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>'

  const documentXml = X +
    `<w:document xmlns:w="${NS_W}" xmlns:r="${REL_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<w:body>${bodyXml}${sectPr}</w:body></w:document>`

  /* ---- package parts ---- */

  const usedImageExts = [...new Set(ctx.media.map(m => m.ext))]
  const IMG_CT = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif' }
  const contentTypes = X +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    usedImageExts.map(ext => `<Default Extension="${ext}" ContentType="${IMG_CT[ext] || 'image/' + ext}"/>`).join('') +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>'

  const rootRels = X +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '</Relationships>'

  const REL_TYPES = {
    styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
    numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
    image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
    hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  }
  const docRels = X +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    ctx.rels.map(r => `<Relationship Id="${r.id}" Type="${REL_TYPES[r.type]}" Target="${xmlAttr(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') +
    '</Relationships>'

  const stylesXml = X +
    `<w:styles xmlns:w="${NS_W}">` +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>' +
    '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="240" w:line="360" w:lineRule="auto"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="1"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="100" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="2"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="160" w:after="80" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="3"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading5"><w:name w:val="heading 5"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="140" w:after="60" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="4"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading6"><w:name w:val="heading 6"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="120" w:after="60" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="5"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="黑体" w:cs="Times New Roman"/><w:b/><w:bCs/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="C9CED6"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F7F8FA"/>' +
    '<w:spacing w:before="80" w:after="160" w:line="360" w:lineRule="auto"/><w:ind w:left="420" w:right="240"/></w:pPr>' +
    '<w:rPr><w:color w:val="595959"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Doc Meta"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>' +
    '<w:pPr><w:spacing w:after="240" w:line="300" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>' +
    '<w:rPr><w:color w:val="7F7F7F"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:spacing w:after="60" w:line="360" w:lineRule="auto"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/>' +
    '<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/><w:spacing w:after="160" w:line="300" w:lineRule="auto"/><w:ind w:left="240" w:right="240"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="宋体" w:cs="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>' +
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
    '<w:tblPr><w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`).join('') +
    '</w:tblBorders></w:tblPr></w:style>' +
    '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
    '</w:styles>'

  const BULLETS = ['\u2022', 'o', '\u25aa']
  const abstractBullet = '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>' +
    Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${BULLETS[i % 3]}"/><w:lvlJc w:val="left"/>` +
      `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:hint="default"/></w:rPr></w:lvl>`).join('') +
    '</w:abstractNum>'
  const NUM_FMTS = ['decimal', 'lowerLetter', 'lowerRoman']
  const abstractNumber = '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>' +
    Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${NUM_FMTS[i % 3]}"/><w:lvlText w:val="%${i + 1}."/><w:lvlJc w:val="left"/>` +
      `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('') +
    '</w:abstractNum>'
  const numberingXml = X + `<w:numbering xmlns:w="${NS_W}">` + abstractBullet + abstractNumber +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
    '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
    '</w:numbering>'

  const iso = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const coreXml = X +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${xmlText(title)}</dc:title><dc:creator>dsh-doclib</dc:creator><cp:lastModifiedBy>dsh-doclib</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>` +
    '</cp:coreProperties>'

  const zip = new JSZip()
  zip.file('[Content_Types].xml', contentTypes)
  zip.folder('_rels').file('.rels', rootRels)
  zip.folder('docProps').file('core.xml', coreXml)
  const word = zip.folder('word')
  word.file('document.xml', documentXml)
  word.file('styles.xml', stylesXml)
  word.file('numbering.xml', numberingXml)
  word.folder('_rels').file('document.xml.rels', docRels)
  for (const m of ctx.media) word.file(m.path.replace(/^word\//, ''), m.buf)

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  return { buffer, filename: sanitizeDocxFilename(title), warnings }
}

/** Turn a document title into a safe `.docx` file name. */
export function sanitizeDocxFilename(title) {
  let base = cleanText(String(title == null ? '' : title)).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim()
  base = base.replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80)
  if (!base) base = '文档'
  return base + '.docx'
}
