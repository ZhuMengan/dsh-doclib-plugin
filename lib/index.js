/**
 * dsh-doclib-plugin — host half.
 *
 * Provides the document library storage and AI endpoints over the DSH web
 * server (`/doclib/api/*`) and serves the UI (`/doclib/ui`). The browser half
 * (`lib/client.js`) renders the library and editor UI in the main panel and
 * embeds this UI in an iframe.
 *
 * Hardening notes:
 *  - every `/doclib/api/*` request must pass source checks (Host/Origin/Sec-Fetch-Site)
 *    and carry the per-process token that is injected into the served UI page;
 *  - the UI is served with a strict CSP whose script-src is the hash of its single
 *    inline script block;
 *  - document HTML is rebuilt through a whitelist sanitizer on every write path;
 *  - library.json carries a schemaVersion, is written atomically under a lock file,
 *    is backed up daily (last 7 kept) and is recovered from backup if corrupted.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { htmlToDocx } from './docx.js'
import { markdownToHtml, htmlToMarkdown } from './markdown.js'
import { launchBrowserWindow } from './openwindow.js'

export const name = 'dsh-doclib'
export const inject = ['webServer', 'tools']

const PLUGIN_VERSION = '0.1.4'
const THEMES = ['ink', 'indigo', 'pine', 'crimson', 'plum', 'amber'] // colour themes selectable in the UI
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const DATA_DIR = path.join(DSH_HOME, 'doclib')
const DB_FILE = path.join(DATA_DIR, 'library.json')
const BACKUP_DIR = path.join(DATA_DIR, 'backups')
const LOCK_FILE = path.join(DATA_DIR, 'library.lock')
const API_PREFIX = '/doclib/api'
const ROUTE_PREFIX = '/doclib'
const UI_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'app.html')

const SCHEMA_VERSION = 1
const BACKUP_KEEP = 7
const LOCK_STALE_MS = 20_000
const LOCK_WAIT_MS = 4_000
const MAX_DOCS = 2000
const MAX_CONTENT_CHARS = 8_000_000
const MAX_DOCX_IMPORT_BYTES = 20 * 1024 * 1024
const MAX_WORKSPACE_DOCX_BYTES = 20 * 1024 * 1024
const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024
const MAX_EMBEDDED_IMAGE_CHARS = 3_000_000 // one data:image/... URL inside document HTML
const MAX_IMPORT_BODY_BYTES = 32 * 1024 * 1024 // base64 of a 20 MB file ≈ 27 MB
const SCAN_INTERVAL_MS = 8000
const WORKSPACE_ROOT = path.join(process.env.DSH_WORKSPACE_ROOT || path.join(os.homedir(), 'Documents', 'deepseek-harness'))

/** Per-process token required on every API call; injected into the UI page as a meta tag. */
const API_TOKEN = crypto.randomBytes(24).toString('hex')

const now = () => Date.now()
const newId = () => 'd' + now().toString(36) + crypto.randomBytes(3).toString('hex')

class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/* ------------------------------ storage ------------------------------ */

function normalizeDb(raw) {
  const db = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = {
    schemaVersion: Number.isInteger(db.schemaVersion) ? db.schemaVersion : 0,
    groups: Array.isArray(db.groups) ? db.groups.filter(g => typeof g === 'string') : [],
    groupColors: db.groupColors && typeof db.groupColors === 'object' && !Array.isArray(db.groupColors) ? db.groupColors : {},
    tags: Array.isArray(db.tags) ? db.tags.filter(t => typeof t === 'string') : [],
    docs: Array.isArray(db.docs) ? db.docs.filter(d => d && typeof d === 'object' && typeof d.id === 'string') : [],
    seenFiles: db.seenFiles && typeof db.seenFiles === 'object' && !Array.isArray(db.seenFiles) ? db.seenFiles : {},
    theme: THEMES.includes(db.theme) ? db.theme : 'ink',
  }
  // v0 (unversioned) → v1: same shape, only the marker was added.
  if (out.schemaVersion < SCHEMA_VERSION) out.schemaVersion = SCHEMA_VERSION
  return out
}

async function readDbFile(file) {
  const raw = await fs.readFile(file, 'utf8')
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('文档库数据格式无效')
  return normalizeDb(parsed)
}

/** Once per calendar day keep a dated snapshot of the library; prune to the newest BACKUP_KEEP. */
async function backupIfNeeded() {
  const day = new Date().toISOString().slice(0, 10)
  const dest = path.join(BACKUP_DIR, `library-${day}.json`)
  try { await fs.access(dest); return } catch {}
  try {
    const st = await fs.stat(DB_FILE)
    if (!st.size) return
    await fs.mkdir(BACKUP_DIR, { recursive: true })
    await fs.copyFile(DB_FILE, dest)
    const names = (await fs.readdir(BACKUP_DIR))
      .filter(f => /^library-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort()
    for (const f of names.slice(0, Math.max(0, names.length - BACKUP_KEEP))) {
      await fs.unlink(path.join(BACKUP_DIR, f)).catch(() => {})
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') return
    console.warn('[dsh-doclib] backup failed:', err && err.message)
  }
}

async function writeDbRaw(db) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await backupIfNeeded()
  // keep the previous version as library.json.bak (recovered if the new file is ever unreadable)
  try {
    const st = await fs.stat(DB_FILE)
    if (st.size) await fs.copyFile(DB_FILE, DB_FILE + '.bak')
  } catch {}
  const data = JSON.stringify({ ...db, schemaVersion: SCHEMA_VERSION })
  const tmp = `${DB_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const fh = await fs.open(tmp, 'w')
  try {
    await fh.writeFile(data, 'utf8')
    try { await fh.sync() } catch {}
  } finally {
    await fh.close()
  }
  try {
    await renameWithRetry(tmp, DB_FILE)
  } catch (err) {
    await fs.unlink(tmp).catch(() => {})
    throw err
  }
}

/** Rename with short retries: on Windows, replacing a file that is briefly open (reader, indexer, antivirus) fails with EPERM/EBUSY. */
async function renameWithRetry(from, to) {
  let lastErr = null
  for (let i = 0; i < 8; i++) {
    try { await fs.rename(from, to); return } catch (err) {
      lastErr = err
      if (!err || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) break
      await new Promise(r => setTimeout(r, 15 + i * 20))
    }
  }
  throw lastErr
}

async function newestBackup() {
  let names = []
  try {
    names = (await fs.readdir(BACKUP_DIR))
      .filter(f => /^library-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort()
      .reverse()
  } catch { return null }
  for (const n of names) {
    const file = path.join(BACKUP_DIR, n)
    try { return { name: n, file, db: await readDbFile(file) } } catch {}
  }
  return null
}

async function recoverDb() {
  try {
    const st = await fs.stat(DB_FILE + '.bak')
    if (st.size) {
      const bak = await readDbFile(DB_FILE + '.bak')
      // never restore a backup written by a newer (unsupported) schema version
      if (bak.schemaVersion <= SCHEMA_VERSION) return { label: 'library.json.bak', db: bak }
    }
  } catch {}
  const daily = await newestBackup()
  return daily && daily.db.schemaVersion <= SCHEMA_VERSION ? { label: 'backups/' + daily.name, db: daily.db } : null
}

async function quarantineDbFile() {
  try { await fs.rename(DB_FILE, path.join(DATA_DIR, `library.corrupt-${now()}.json`)) } catch {}
}

/** Read the library from disk; on parse failure fall back to the previous version / newest backup and keep the bad file aside. */
async function loadDb() {
  try {
    const db = await readDbFile(DB_FILE)
    if (db.schemaVersion > SCHEMA_VERSION) {
      throw new ApiError(409, `文档库数据版本 v${db.schemaVersion} 高于当前插件支持的 v${SCHEMA_VERSION}，请升级插件`)
    }
    return db
  } catch (err) {
    if (err instanceof ApiError) throw err
    if (err && err.code === 'ENOENT') return normalizeDb({})
    console.error('[dsh-doclib] library.json is unreadable:', err && err.message)
    const rec = await recoverDb()
    await quarantineDbFile()
    if (rec) {
      console.warn('[dsh-doclib] restored library from', rec.label)
      try { await writeDbRaw(rec.db) } catch (e) { console.error('[dsh-doclib] could not rewrite restored library:', e && e.message) }
      return rec.db
    }
    console.warn('[dsh-doclib] no usable backup; starting with an empty library (damaged file kept aside)')
    return normalizeDb({})
  }
}

/* ---- cross-process write lock (one lock file in DATA_DIR, stale after LOCK_STALE_MS) ---- */

async function acquireLock() {
  await fs.mkdir(DATA_DIR, { recursive: true })
  const deadline = now() + LOCK_WAIT_MS
  for (;;) {
    try {
      const fh = await fs.open(LOCK_FILE, 'wx')
      try { await fh.writeFile(`${process.pid} ${now()}`, 'utf8') } finally { await fh.close() }
      return
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err
      try {
        const st = await fs.stat(LOCK_FILE)
        if (now() - st.mtimeMs > LOCK_STALE_MS) {
          await fs.unlink(LOCK_FILE).catch(() => {})
          continue
        }
      } catch {}
      if (now() > deadline) throw new ApiError(503, '文档库正被另一个窗口写入，请稍后重试')
      await new Promise(r => setTimeout(r, 40))
    }
  }
}

async function releaseLock() {
  await fs.unlink(LOCK_FILE).catch(() => {})
}

let mutateChain = Promise.resolve()

/**
 * Serialize a read-modify-write of library.json across calls and processes.
 * The mutator receives the freshest database; throwing skips the write.
 */
function mutateDb(mutator) {
  const run = mutateChain.then(async () => {
    await acquireLock()
    try {
      const db = await loadDb()
      if (db.schemaVersion > SCHEMA_VERSION) {
        throw new ApiError(409, `文档库数据版本 v${db.schemaVersion} 高于当前插件支持的 v${SCHEMA_VERSION}，请升级插件`)
      }
      const result = await mutator(db)
      await writeDbRaw(db)
      return result
    } finally {
      await releaseLock()
    }
  })
  mutateChain = run.then(() => {}, () => {})
  return run
}

/* ------------------------------ helpers ------------------------------ */

function json(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(data),
  })
  res.end(data)
}

/** Source checks for anything served on /doclib: only the desktop shell or loopback browser pages. */
const ALLOWED_ORIGIN = /^(dsh-app:|dsh-app:\/\/)|^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i
function requestAllowed(req) {
  const origin = req.headers.origin
  if (origin && !ALLOWED_ORIGIN.test(origin)) return false
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') return false
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase()
  if (!/^(127\.0\.0\.1|localhost|\[::1\]|dsh-app)$/.test(host)) return false
  return true
}

function tokenOk(req) {
  const got = Buffer.from(String(req.headers['x-doclib-token'] || ''), 'utf8')
  const want = Buffer.from(API_TOKEN, 'utf8')
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

async function readJsonBody(req, limit = MAX_JSON_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new ApiError(413, '请求内容过大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new ApiError(400, '请求体不是合法的 JSON') }
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return []
  return [...new Set(tags.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 12)
}

function cleanDocPatch(input) {
  const out = {}
  if (typeof input.title === 'string') out.title = input.title.trim().slice(0, 120) || '未命名文档'
  if (typeof input.group === 'string') out.group = input.group.trim().slice(0, 40)
  if (Array.isArray(input.tags)) out.tags = cleanTags(input.tags)
  if (typeof input.content === 'string') out.content = sanitizeDocHtml(input.content.slice(0, MAX_CONTENT_CHARS))
  if (typeof input.session === 'string') out.session = input.session.slice(0, 200)
  if (typeof input.source === 'string' && ['ai', 'manual', 'import'].includes(input.source)) out.source = input.source
  if (typeof input.indent === 'boolean') out.indent = input.indent
  if (typeof input.lh === 'string') out.lh = input.lh
  if (typeof input.margin === 'string') out.margin = input.margin
  return out
}

/* ------------------------------ html sanitizer ------------------------------ */

const SANITIZE_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'span', 'br', 'hr', 'blockquote', 'ul', 'ol', 'li', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'code', 'pre', 'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'])
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'applet', 'svg', 'math', 'template', 'noscript', 'link', 'meta', 'base', 'form', 'input', 'textarea', 'select', 'option', 'button', 'title', 'frameset', 'frame', 'audio', 'video', 'source', 'canvas', 'map', 'area', 'picture'])
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const ALLOWED_CLASSES = new Set(['doc-meta'])
const ALLOWED_STYLE_PROPS = new Set([
  'font-family', 'font-size', 'color', 'background-color', 'text-align', 'text-decoration', 'text-decoration-line',
  'font-weight', 'font-style', 'line-height', 'text-indent', 'margin-left', 'margin-right', 'letter-spacing', 'vertical-align',
  // tables & images
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-width', 'border-style', 'border-color',
  'border-collapse', 'border-spacing', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'table-layout', 'overflow-wrap', 'word-break', 'white-space',
])
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: '\t', newline: '\n' }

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

function getAttr(attrText, name) {
  const re = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>]+))', 'i')
  const m = re.exec(attrText)
  return m ? (m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]) : null
}

function sanitizeStyle(raw) {
  const out = []
  for (const decl of decodeEntities(raw).split(';')) {
    const i = decl.indexOf(':')
    if (i < 0) continue
    const prop = decl.slice(0, i).trim().toLowerCase()
    const val = decl.slice(i + 1).trim()
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue
    if (!val || val.length > 200) continue
    if (/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding|[<>\\]|\/\*|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(val)) continue
    out.push(prop + ':' + val)
  }
  return out.join(';')
}

function safeHref(raw) {
  const decoded = decodeEntities(raw).trim()
  if (!decoded) return null
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '')
  if (!/^(https?:\/\/|mailto:|#)/i.test(compact)) return null
  return decoded
}

/** Only inline raster images stored as base64 data URLs are kept (no remote tracking, no SVG). */
function safeImageSrc(raw) {
  const decoded = decodeEntities(raw || '').trim()
  if (!decoded || decoded.length > MAX_EMBEDDED_IMAGE_CHARS) return null
  if (!/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(decoded)) return null
  return decoded
}

/**
 * Rebuild the given HTML using only whitelisted tags/attributes/styles.
 * Unknown tags are unwrapped, dangerous containers are removed with their content,
 * stray '<' is escaped. Safe to run on untrusted input.
 */
function sanitizeDocHtml(html) {
  let s = String(html == null ? '' : html)
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  let out = ''
  let i = 0
  const n = s.length
  let dropTag = ''
  let dropDepth = 0
  while (i < n) {
    const lt = s.indexOf('<', i)
    if (lt < 0) {
      if (!dropDepth) out += s.slice(i)
      break
    }
    if (lt > i && !dropDepth) out += s.slice(i, lt)
    const m = /^<(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(s.slice(lt))
    if (!m) {
      if (!dropDepth) out += '&lt;'
      i = lt + 1
      continue
    }
    const [whole, slash, rawName, attrText] = m
    const tag = rawName.toLowerCase()
    const isClose = slash === '/'
    const selfClose = /\/\s*>$/.test(whole)
    i = lt + whole.length
    if (dropDepth > 0) {
      if (tag === dropTag) {
        if (isClose) { dropDepth--; if (dropDepth === 0) dropTag = '' }
        else if (!selfClose) dropDepth++
      }
      continue
    }
    if (DROP_WITH_CONTENT.has(tag)) {
      if (!isClose && !selfClose && !VOID_TAGS.has(tag)) { dropTag = tag; dropDepth = 1 }
      continue
    }
    if (!SANITIZE_TAGS.has(tag)) continue // unwrap unknown tag, keep its text
    if (tag === 'img') {
      if (isClose) continue
      const src = safeImageSrc(getAttr(attrText, 'src'))
      if (!src) continue
      let ia = ` src="${escapeHtml(src)}"`
      const alt = getAttr(attrText, 'alt')
      if (alt) ia += ` alt="${escapeHtml(decodeEntities(alt).slice(0, 200))}"`
      for (const dim of ['width', 'height']) {
        const n = parseInt(getAttr(attrText, dim) || '', 10)
        if (Number.isFinite(n) && n > 0) ia += ` ${dim}="${Math.min(4096, n)}"`
      }
      const ist = getAttr(attrText, 'style')
      if (ist) {
        const cleaned = sanitizeStyle(ist)
        if (cleaned) ia += ` style="${escapeHtml(cleaned)}"`
      }
      out += `<img${ia}>`
      continue
    }
    if (isClose) { if (!VOID_TAGS.has(tag)) out += `</${tag}>`; continue }
    let attrs = ''
    if (tag === 'a') {
      const href = getAttr(attrText, 'href')
      const safe = href && safeHref(href)
      if (safe) attrs += ` href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer nofollow"`
    }
    if (tag === 'td' || tag === 'th') {
      const cs = parseInt(getAttr(attrText, 'colspan') || '', 10)
      if (Number.isFinite(cs) && cs > 1) attrs += ` colspan="${Math.min(20, cs)}"`
    }
    const cls = getAttr(attrText, 'class')
    if (cls) {
      const kept = decodeEntities(cls).split(/\s+/).filter(c => ALLOWED_CLASSES.has(c) || ((tag === 'code' || tag === 'pre') && /^language-[a-z0-9+#._-]{1,24}$/i.test(c)))
      if (kept.length) attrs += ` class="${kept.join(' ')}"`
    }
    const style = getAttr(attrText, 'style')
    if (style) {
      const cleaned = sanitizeStyle(style)
      if (cleaned) attrs += ` style="${escapeHtml(cleaned)}"`
    }
    out += `<${tag}${attrs}>`
  }
  return out
}

/* ------------------------------ docx helpers ------------------------------ */

async function convertDocxToHtml(buf, filename) {
  const mammothMod = await import('mammoth')
  const mammoth = mammothMod.default || mammothMod
  const converted = await mammoth.convertToHtml({ buffer: buf }, {
    convertImage: mammoth.images.imgElement(async (image) => {
      try {
        const ct = String(image.contentType || '').toLowerCase()
        const mime = ct === 'image/jpg' ? 'image/jpeg' : ct
        if (!/^image\/(?:png|jpeg|gif)$/.test(mime)) return { src: '' }
        const b64 = String(await image.read('base64')).replace(/\s+/g, '')
        const src = `data:${mime};base64,${b64}`
        return src.length <= MAX_EMBEDDED_IMAGE_CHARS ? { src } : { src: '' }
      } catch { return { src: '' } }
    }),
  })
  let content = sanitizeDocHtml(String(converted.value || ''))
  content = content.replace(/<p>\s*(<br\s*\/?>)?\s*<\/p>/gi, '')
  const title = String(filename || '导入的文档').replace(/\.[^.]+$/, '') || '导入的文档'
  if (!/<h1[\s>]/i.test(content)) {
    content = `<h1>${escapeHtml(title)}</h1><p class="doc-meta">导入自 ${escapeHtml(filename || '')}</p>` + content
  }
  if (!/<p[\s>]/i.test(content)) content += '<p><br></p>'
  return { title, content }
}

function plainTextOfHtml(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

/** Convert a Markdown document into the library's HTML subset; title comes from the first h1, else the file name. */
function convertMarkdownToHtml(mdText, filename) {
  const name = String(filename || '导入的文档.md').replace(/\.[^.]+$/, '') || '导入的文档'
  let content = sanitizeDocHtml(markdownToHtml(String(mdText == null ? '' : mdText)))
  content = content.replace(/<p>\s*(<br\s*\/?>)?\s*<\/p>/gi, '')
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(content)
  const title = (h1 ? plainTextOfHtml(h1[1]) : '') || name.slice(0, 120) || '导入的文档'
  if (!h1) {
    content = `<h1>${escapeHtml(title)}</h1><p class="doc-meta">导入自 ${escapeHtml(filename || '')}</p>` + content
  }
  if (!/<p[\s>]/i.test(content)) content += '<p><br></p>'
  return { title, content }
}

/** Export a document as Markdown text (GFM subset). */
function exportMarkdown(title, content) {
  const md = htmlToMarkdown(sanitizeDocHtml(String(content || '').slice(0, MAX_CONTENT_CHARS)))
  const safeTitle = String(title || '文档').trim().slice(0, 120).replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || '文档'
  return { filename: safeTitle + '.md', markdown: md }
}

function inlineMd(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
}

/** Turn plain text / light markdown produced by a model into library HTML. */
function htmlFromPlainText(title, content) {
  const raw = String(content || '').replace(/\r\n?/g, '\n').trim()
  if (/^<(h1|p|div|section|article|blockquote|ul|ol|h2|h3)[\s>]/i.test(raw)) {
    let html = raw
    if (!/<h1[\s>]/i.test(html)) html = `<h1>${escapeHtml(title)}</h1>` + html
    return sanitizeDocHtml(html)
  }
  const out = []
  let para = []
  let list = null
  let listItems = []
  let quote = []
  let headPending = true
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`); para = []; headPending = false } }
  const flushList = () => { if (list) { out.push(`<${list}>${listItems.join('')}</${list}>`); list = null; listItems = []; headPending = false } }
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote><p>${quote.map(inlineMd).join('<br>')}</p></blockquote>`); quote = []; headPending = false } }
  const flushAll = () => { flushPara(); flushList(); flushQuote() }
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t) { flushAll(); continue }
    let m
    if ((m = t.match(/^(#{1,6})\s+(.*)$/))) {
      flushAll()
      if (m[1].length <= 2 && headPending) { headPending = false; continue } // leading "# 标题" duplicates the doc h1
      const lvl = m[1].length <= 2 ? 2 : 3
      out.push(`<h${lvl}>${inlineMd(m[2].replace(/\s+#+\s*$/, ''))}</h${lvl}>`)
      headPending = false
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flushAll(); continue }
    if ((m = t.match(/^[-*+•]\s+(.*)$/))) {
      flushPara(); flushQuote()
      if (list && list !== 'ul') flushList()
      list = 'ul'; listItems.push(`<li>${inlineMd(m[1])}</li>`); headPending = false
      continue
    }
    if ((m = t.match(/^\d+[.、)]\s*(.*)$/))) {
      flushPara(); flushQuote()
      if (list && list !== 'ol') flushList()
      list = 'ol'; listItems.push(`<li>${inlineMd(m[1])}</li>`); headPending = false
      continue
    }
    if ((m = t.match(/^>\s?(.*)$/))) {
      flushPara(); flushList()
      quote.push(m[1]); headPending = false
      continue
    }
    flushList(); flushQuote()
    if (!para.length) headPending = false
    para.push(t)
  }
  flushAll()
  const body = out.join('') || '<p><br></p>'
  return `<h1>${escapeHtml(title)}</h1><p class="doc-meta">AI 生成 · ${new Date().toLocaleDateString('zh-CN')}</p>` + body
}

/** Create one library document (used by the agent tool and by the workspace watcher). */
async function addDocRecord(fields) {
  return mutateDb(db => {
    if (db.docs.length >= MAX_DOCS) throw new ApiError(413, `文档库已满（最多 ${MAX_DOCS} 篇），请先删除一些文档`)
    const doc = {
      id: newId(),
      title: '未命名文档',
      group: '',
      tags: [],
      source: 'ai',
      session: '',
      content: '',
      indent: true,
      lh: '1.9',
      margin: 'normal',
      createdAt: now(),
      updatedAt: now(),
      ...fields,
    }
    doc.content = sanitizeDocHtml(String(doc.content || '').slice(0, MAX_CONTENT_CHARS))
    for (const t of doc.tags) if (!db.tags.includes(t)) db.tags.push(t)
    if (doc.group && !db.groups.includes(doc.group)) db.groups.push(doc.group)
    db.docs.unshift(doc)
    return doc
  })
}

/* ------------------------------ workspace watcher ------------------------------ */

async function listWorkspaceDocx() {
  const found = []
  async function walk(dir, depth) {
    if (depth > 6) return
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) await walk(full, depth + 1)
      else if (/\.docx$/i.test(ent.name) && !ent.name.startsWith('~$')) found.push(full)
    }
  }
  await walk(WORKSPACE_ROOT, 0)
  return found
}

async function scanWorkspaceDocx() {
  const found = await listWorkspaceDocx()
  if (!found.length) return { added: 0 }
  const snapshot = await loadDb()
  // quick pre-check: only take the lock when some file is new or changed
  const candidates = []
  for (const file of found) {
    let stat
    try { stat = await fs.stat(file) } catch { continue }
    const sig = stat.size + ':' + Math.round(stat.mtimeMs)
    if (snapshot.seenFiles[file] === sig) continue
    candidates.push({ file, sig, size: stat.size })
  }
  if (!candidates.length) return { added: 0 }
  return mutateDb(async db => {
    let added = 0
    db.seenFiles = db.seenFiles || {}
    for (const { file, sig, size } of candidates) {
      if (db.seenFiles[file] === sig) continue
      if (size > MAX_WORKSPACE_DOCX_BYTES) {
        console.warn('[dsh-doclib] skip oversized workspace docx:', file, size)
        db.seenFiles[file] = sig
        continue
      }
      try {
        const cached = db.docs.find(d => d.srcFile === file)
        if (!cached && db.docs.length >= MAX_DOCS) {
          console.warn('[dsh-doclib] library is full; skip auto-archive of', file)
          continue
        }
        const { title, content } = await convertDocxToHtml(await fs.readFile(file), path.basename(file))
        const rel = path.relative(WORKSPACE_ROOT, path.dirname(file))
        const session = rel && rel !== '.' ? rel.split(path.sep).filter(Boolean).pop() : '默认工作区'
        const doc = cached
        if (doc) {
          Object.assign(doc, { title, content, updatedAt: now() })
        } else {
          db.docs.unshift({
            id: newId(), title, group: '', tags: [], source: 'ai', session, content,
            createdAt: now(), updatedAt: now(), indent: true, lh: '1.9', margin: 'normal', srcFile: file,
          })
          added++
          console.log('[dsh-doclib] auto-archived workspace docx:', file)
        }
        db.seenFiles[file] = sig
      } catch (err) {
        console.error('[dsh-doclib] failed to archive', file, err && err.message)
        db.seenFiles[file] = sig // avoid retry storms on broken files
      }
    }
    return { added }
  })
}

/* ------------------------------ AI ------------------------------ */

function stripModelFormatting(text) {
  let t = String(text || '').trim()
  const fence = t.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/)
  if (fence) t = fence[1].trim()
  if (/^[「“"']([\s\S]*)[」”"']$/.test(t) && !/[\n]/.test(t)) {
    const inner = t.slice(1, -1)
    if (!/[「“"']/.test(inner)) t = inner
  }
  return t.trim()
}

async function callModel(ctx, { system, prompt, maxTokens = 1000, signal: externalSignal, onDelta }) {
  const llm = ctx.get('llm')
  const adm = ctx.get('agentDefaultModel')
  if (!llm) throw new Error('模型服务还没就绪（llm 服务未加载）')
  if (!adm) throw new Error('没有找到默认模型配置（agent-default-model 未加载）')
  const sel = adm.currentSelection()
  if (!sel || !sel.provider || !sel.model) throw new Error('尚未配置默认模型')
  const mod = await import('@deepseek-ai/dsh-llm')
  const { BlockAssembler, createUserMessage } = mod
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('AI 请求超时（90 秒）')), 90_000)
  const onAbort = () => { try { controller.abort(new Error('已取消')) } catch {} }
  if (externalSignal) {
    if (externalSignal.aborted) onAbort()
    else if (typeof externalSignal.addEventListener === 'function') externalSignal.addEventListener('abort', onAbort, { once: true })
  }
  const t0 = now()
  try {
    const call = await llm.prepareCall({
      provider: sel.provider,
      model: sel.model,
      maxTokens,
      ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}),
    }, controller.signal)
    const message = createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'doclib' },
    })
    const options = {
      ...call.config,
      messages: [message],
      system,
      signal: controller.signal,
    }
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      assembler.push(chunk)
      if (onDelta && chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
        try { onDelta(chunk.text) } catch {}
      }
    }
    const blocks = assembler.blocks()
    const out = blocks.filter(b => b && b.type === 'text').map(b => b.text || '').join('').trim()
    if (!out) {
      const finish = assembler.finish ? assembler.finish.kind : 'unknown'
      throw new Error(`模型没有返回文字内容（finish: ${finish}）`)
    }
    console.log(`[dsh-doclib] ai call ok (${sel.provider}/${sel.model}) in ${now() - t0}ms, ${out.length} chars`)
    return { text: out, model: sel.model }
  } finally {
    clearTimeout(timer)
    if (externalSignal && typeof externalSignal.removeEventListener === 'function') externalSignal.removeEventListener('abort', onAbort)
  }
}

const EDIT_SYSTEM = [
  '你是一位严谨的中文文字编辑。用户会给出【原文】和【修改要求】，请按修改要求直接改写原文。',
  '规则：只输出改写后的正文本身；不要解释、不要寒暄、不要加引号、不要用 Markdown 代码块；',
  '保持原文的段落结构与语气连贯；不要添加原文没有的情节；如果修改要求不够明确，就按最合理、最克制的理解处理。',
].join('\n')

const CONTINUE_SYSTEM = [
  '你是一位中文写作助手。用户会给出【上文】和【续写要求】，请接着上文写出接下来的内容。',
  '规则：只输出续写的新内容本身，不要重复上文，不要解释、不要加引号、不要用 Markdown 代码块；',
  '如果续写的是段落中间，要让句子自然衔接，且只写一小段（一到两句）或按要求的长度；文风、人称、时态与上文保持一致。',
].join('\n')

const POLISH_SYSTEM = [
  '你是一位严谨的中文文字编辑。用户会给出一组按编号排列的段落（JSON 字符串数组）。',
  '请逐段润色：让文字更通顺、精炼、有表现力，修正错别字和病句；不要改变原意，不要增添原文没有的事实、人物或情节，不要合并或拆分段落。',
  '只输出一个 JSON 字符串数组，长度和顺序必须与输入完全一致；数组中第 i 项是第 i 段的润色结果（纯文本，不要 Markdown、不要解释、不要代码块）。',
].join('\n')

/** Parse the JSON string array returned for a polish request (tolerates code fences / surrounding prose). */
function parseJsonStringArray(text) {
  let t = String(text || '').trim()
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const candidates = [t]
  const a = t.indexOf('[')
  const b = t.lastIndexOf(']')
  if (a >= 0 && b > a) candidates.push(t.slice(a, b + 1))
  for (const c of candidates) {
    try {
      const v = JSON.parse(c)
      if (Array.isArray(v) && v.every(x => typeof x === 'string')) return v
    } catch {}
  }
  return null
}

const PROOFREAD_SYSTEM = [
  '你是一位严谨的中文校对编辑。用户会给出一个按编号排列的段落 JSON 数组，请找出其中的错别字、同音字或形近字误用、明显的漏字多字，以及明显的标点误用。',
  '规则：只报告你有把握的错误，不要做文风润色，不要改写通顺的句子，不要挑剔可接受的异体写法；没有发现错误时输出 []。',
  '只输出一个 JSON 数组，不要解释、不要代码块。数组每一项是一个对象：',
  '{"block": 段落下标（从 0 开始）, "wrong": "原文中连续出现的错误片段（必须能逐字在该段找到）", "right": "改正后的片段", "reason": "不超过 12 个字的说明"}',
  'wrong 与 right 尽量只包含出错的最小片段；同一处错误只报一次。',
].join('\n')

/** Parse a JSON array of objects (tolerates code fences and text around the array). */
function parseJsonObjectArray(text) {
  let t = String(text || '').trim()
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const candidates = [t]
  const a = t.indexOf('[')
  const b = t.lastIndexOf(']')
  if (a >= 0 && b > a) candidates.push(t.slice(a, b + 1))
  for (const c of candidates) {
    try {
      const v = JSON.parse(c)
      if (Array.isArray(v)) return v
    } catch {}
  }
  return null
}

async function handleAi(ctx, action, body, aiOpts = {}) {
  const signal = aiOpts.signal
  const onDelta = aiOpts.onDelta
  if (action === 'edit') {
    const text = String(body.text || '')
    const instruction = String(body.instruction || '').trim()
    if (!text.trim()) throw new Error('没有可修改的文字')
    if (!instruction) throw new Error('请先告诉 AI 想怎么改')
    const prompt = `【原文】\n${text}\n\n【修改要求】\n${instruction}`
    const r = await callModel(ctx, { system: EDIT_SYSTEM, prompt, maxTokens: Math.min(8000, 3000 + text.length * 3), signal, onDelta })
    return { result: stripModelFormatting(r.text), model: r.model }
  }
  if (action === 'write') {
    const instruction = String(body.instruction || '').trim()
    const before = String(body.before || '').trim()
    if (!instruction) throw new Error('请先告诉 AI 想写什么')
    const prompt = `${before ? `【上文】\n${before}\n\n` : ''}【写作要求】\n${instruction}\n\n请直接写出这一段正文。`
    const r = await callModel(ctx, { system: CONTINUE_SYSTEM, prompt, maxTokens: 3000, signal, onDelta })
    return { result: stripModelFormatting(r.text), model: r.model }
  }
  if (action === 'continue') {
    const prev = String(body.prev || '').trim()
    const text = String(body.text || '').trim()
    const instruction = String(body.instruction || '').trim()
    const prompt = [
      prev ? `【上文】\n${prev}` : '',
      `【需要接着写的位置】\n${text ? text + '\n（上面的文字到此结束，请紧接着往下写）' : '（这里是一个新的段落，请接着上文另起一段继续写）'}`,
      instruction ? `【续写要求】\n${instruction}` : '【续写要求】\n顺着上文自然地继续写下去，一到两句即可。',
    ].filter(Boolean).join('\n\n')
    const r = await callModel(ctx, { system: CONTINUE_SYSTEM, prompt, maxTokens: 5000, signal, onDelta })
    return { result: stripModelFormatting(r.text), model: r.model }
  }
  if (action === 'polish') {
    const blocks = Array.isArray(body.blocks) ? body.blocks.map(b => String(b == null ? '' : b)) : []
    if (!blocks.length) throw new Error('没有可润色的正文')
    if (blocks.length > 400) throw new Error('段落太多（最多 400 段），请分次润色')
    const total = blocks.reduce((n, b) => n + b.length, 0)
    if (total > 30_000) throw new Error('正文过长（最多约 3 万字），请分次润色')
    const instruction = String(body.instruction || '').trim()
    const prompt = [
      `【待润色段落】（JSON 数组，共 ${blocks.length} 段）`,
      JSON.stringify(blocks),
      instruction ? `【润色要求】\n${instruction}` : '',
      '请逐段润色后输出等长的 JSON 字符串数组。',
    ].filter(Boolean).join('\n\n')
    const r = await callModel(ctx, { system: POLISH_SYSTEM, prompt, maxTokens: Math.min(16000, 2500 + Math.round(total * 3)), signal, onDelta })
    const results = parseJsonStringArray(r.text)
    if (!results || results.length !== blocks.length) {
      throw new Error(`AI 返回的段落数量与原文不一致（原文 ${blocks.length} 段，返回 ${results ? results.length + ' 段' : '无法解析'}），请重试`)
    }
    return { results, model: r.model }
  }
  if (action === 'proofread') {
    const blocks = Array.isArray(body.blocks) ? body.blocks.map(b => String(b == null ? '' : b)) : []
    if (!blocks.length) throw new Error('没有可检查的正文')
    if (blocks.length > 400) throw new Error('段落太多（最多 400 段），请分次检查')
    const total = blocks.reduce((n, b) => n + b.length, 0)
    if (total > 30_000) throw new Error('正文过长（最多约 3 万字），请分次检查')
    const prompt = [
      `【待校对的段落】（JSON 数组，共 ${blocks.length} 段，段落下标从 0 开始）`,
      JSON.stringify(blocks),
      '请只挑出错别字、漏字多字与明显的标点错误，输出 JSON 数组；没有发现就输出 []。',
    ].join('\n\n')
    const r = await callModel(ctx, { system: PROOFREAD_SYSTEM, prompt, maxTokens: Math.min(8000, 1500 + Math.round(total * 1.5)), signal, onDelta })
    const raw = parseJsonObjectArray(r.text)
    if (raw === null) throw new Error('AI 返回的结果无法解析，请重试')
    const findings = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const block = typeof item.block === 'number' ? item.block : parseInt(item.block, 10)
      const wrong = typeof item.wrong === 'string' ? item.wrong : ''
      const right = typeof item.right === 'string' ? item.right : ''
      const reason = typeof item.reason === 'string' ? item.reason.trim().slice(0, 24) : ''
      if (!Number.isInteger(block) || block < 0 || block >= blocks.length) continue
      if (!wrong.trim() || !right.trim() || wrong === right) continue
      if (wrong.length > 80 || right.length > 80) continue
      if (!blocks[block].includes(wrong)) continue // model must quote text that really exists
      if (findings.some(f => f.block === block && f.wrong === wrong)) continue
      findings.push({ id: findings.length + 1, block, wrong, right, reason })
      if (findings.length >= 60) break
    }
    return { findings, model: r.model }
  }
  throw new Error('未知的 AI 操作: ' + action)
}

/* ------------------------------ routes ------------------------------ */

function aiAvailability(apiCtx) {
  let llm = null, adm = null
  try { llm = apiCtx.get('llm'); adm = apiCtx.get('agentDefaultModel') } catch {}
  let sel = null
  try { sel = adm ? adm.currentSelection() : null } catch {}
  return { available: !!(llm && adm), provider: sel && sel.provider, model: sel && sel.model }
}

/** Everything a standalone editor window needs besides the document itself (no other docs are shipped). */
function editorBootData(apiCtx, db, doc) {
  return {
    doc,
    theme: db.theme || 'ink',
    groups: db.groups,
    groupColors: db.groupColors || {},
    tags: db.tags,
    ai: aiAvailability(apiCtx),
  }
}

async function handle(apiCtx, req, res, sub, query) {
  const method = (req.method || 'GET').toUpperCase()
  const seg = sub.replace(/^\/+/, '').split('/').filter(Boolean).map(decodeURIComponent)

  if (seg[0] === 'ping') return json(res, 200, { ok: true, version: PLUGIN_VERSION })

  // Server-sent events for AI actions: "start" → "delta"* → "done" | "error".
  // Closing the connection aborts the upstream model request.
  if (seg[0] === 'ai' && seg[1] === 'stream' && method === 'POST') {
    const ac = new AbortController()
    let closed = false
    if (typeof res.on === 'function') {
      res.on('close', () => { if (!res.writableEnded) { closed = true; try { ac.abort(new Error('已取消')) } catch {} } })
    }
    let headersSent = false
    const send = (type, data) => {
      if (closed) return
      try { res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`) } catch {}
    }
    try {
      const body = await readJsonBody(req)
      const action = ['edit', 'write', 'continue'].includes(body.action) ? body.action : 'continue'
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      })
      headersSent = true
      send('start', { action })
      const out = await handleAi(apiCtx, action, body, {
        signal: ac.signal,
        onDelta: (text) => send('delta', { text }),
      })
      if (!closed) { send('done', out); try { res.end() } catch {} }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err)
      if (!headersSent) return json(res, 200, { ok: false, error: msg })
      if (!closed) { console.error('[dsh-doclib] ai stream error:', err); send('error', { error: msg }); try { res.end() } catch {} }
      else console.log('[dsh-doclib] ai stream cancelled by client')
    }
    return
  }

  if (seg[0] === 'ai' && method === 'POST') {
    try {
      const body = await readJsonBody(req)
      const out = await handleAi(apiCtx, seg[1], body)
      return json(res, 200, { ok: true, ...out })
    } catch (err) {
      console.error('[dsh-doclib] ai error:', err)
      return json(res, 200, { ok: false, error: err && err.message ? err.message : String(err) })
    }
  }

  if (seg[0] === 'import' && method === 'POST') {
    try {
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES)
      const filename = String(body.filename || 'imported.docx')
      const base64 = String(body.dataBase64 || '')
      if (!base64) throw new Error('没有收到文件内容')
      const ext = (filename.split('.').pop() || '').toLowerCase()
      if (!['docx', 'md', 'markdown'].includes(ext)) throw new Error('目前只支持解析 .docx 与 .md 文件，请先用 Word/WPS 另存为 .docx 或另存为 Markdown')
      const buf = Buffer.from(base64, 'base64')
      if (buf.length > MAX_DOCX_IMPORT_BYTES) throw new Error('文件太大（最大支持 20 MB）')
      const { title, content } = ext === 'docx'
        ? await convertDocxToHtml(buf, filename)
        : convertMarkdownToHtml(buf.toString('utf8'), filename)
      return json(res, 200, { ok: true, title, content })
    } catch (err) {
      console.error('[dsh-doclib] import error:', err)
      return json(res, 200, { ok: false, error: (err && err.message) || String(err) })
    }
  }

  if (seg[0] === 'export' && method === 'POST') {
    try {
      const body = await readJsonBody(req, MAX_JSON_BODY_BYTES)
      const title = String(body.title || '文档').trim().slice(0, 120) || '文档'
      const content = sanitizeDocHtml(String(body.content || '').slice(0, MAX_CONTENT_CHARS))
      const opts = body.options && typeof body.options === 'object' ? body.options : {}
      const margin = ['normal', 'narrow', 'wide'].includes(opts.margin) ? opts.margin : 'normal'
      const lh = /^\d(?:\.\d+)?$/.test(String(opts.lh || '')) ? String(opts.lh) : '1.9'
      const out = await htmlToDocx({ html: content, title, options: { indent: opts.indent !== false, lh, margin } })
      return json(res, 200, {
        ok: true,
        filename: out.filename,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: out.buffer.length,
        warnings: out.warnings,
        dataBase64: out.buffer.toString('base64'),
      })
    } catch (err) {
      console.error('[dsh-doclib] export error:', err)
      return json(res, 200, { ok: false, error: (err && err.message) || String(err) })
    }
  }

  if (seg[0] === 'export-md' && method === 'POST') {
    try {
      const body = await readJsonBody(req, MAX_JSON_BODY_BYTES)
      const out = exportMarkdown(body.title, body.content)
      const buf = Buffer.from(out.markdown, 'utf8')
      return json(res, 200, {
        ok: true,
        filename: out.filename,
        mime: 'text/markdown; charset=utf-8',
        bytes: buf.length,
        dataBase64: buf.toString('base64'),
      })
    } catch (err) {
      console.error('[dsh-doclib] markdown export error:', err)
      return json(res, 200, { ok: false, error: (err && err.message) || String(err) })
    }
  }

  if (seg[0] === 'open-window' && method === 'POST') {
    const body = await readJsonBody(req)
    const docId = String(body.docId || '')
    if (!docId) throw new ApiError(400, '缺少文档 ID')
    const db = await loadDb()
    if (!db.docs.some(d => d.id === docId)) throw new ApiError(404, '文档不存在')
    let origin = ''
    try {
      if (apiCtx.webServer && typeof apiCtx.webServer.getOrigin === 'function') origin = String(apiCtx.webServer.getOrigin() || '')
    } catch {}
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin)) {
      const host = String(req.headers.host || '')
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) throw new ApiError(400, '无法确定本机服务地址')
      origin = 'http://' + host
    }
    const url = origin + '/doclib/ui?doc=' + encodeURIComponent(docId) + (body.newDoc ? '&new=1' : '')
    const launched = launchBrowserWindow(url)
    console.log('[dsh-doclib] open editor window:', launched.launched ? (launched.via || 'browser') + (launched.mode ? ' (' + launched.mode + ')' : '') : (launched.reason || 'not-launched'), docId)
    return json(res, 200, { ok: true, url, launched: !!launched.launched, via: launched.via || '', mode: launched.mode || '', skipped: !!launched.skipped })
  }

  if (seg[0] === 'state' && method === 'GET') {
    const db = await loadDb()
    return json(res, 200, {
      ok: true,
      docs: db.docs,
      groups: db.groups,
      groupColors: db.groupColors || {},
      tags: db.tags,
      theme: db.theme || 'ink',
      ai: aiAvailability(apiCtx),
      dataDir: DATA_DIR,
      limits: { maxDocs: MAX_DOCS, maxContentChars: MAX_CONTENT_CHARS, maxDocxBytes: MAX_DOCX_IMPORT_BYTES },
    })
  }

  // Single-document payload for standalone editor windows (fallback when the page was not prefilled).
  if (seg[0] === 'doc' && seg.length === 1 && method === 'GET') {
    const docId = String((query && query.get('id')) || '')
    if (!docId) throw new ApiError(400, '缺少文档 ID')
    const db = await loadDb()
    const doc = db.docs.find(d => d.id === docId)
    if (!doc) throw new ApiError(404, '文档不存在')
    return json(res, 200, { ok: true, ...editorBootData(apiCtx, db, doc) })
  }

  if (seg[0] === 'docs' && method === 'POST' && seg.length === 1) {
    const body = await readJsonBody(req)
    const patch = cleanDocPatch(body)
    const doc = await mutateDb(db => {
      if (db.docs.length >= MAX_DOCS) throw new ApiError(413, `文档库已满（最多 ${MAX_DOCS} 篇），请先删除一些文档`)
      const d = {
        id: newId(),
        title: '未命名文档',
        group: '',
        tags: [],
        source: 'manual',
        session: '',
        content: '',
        indent: true,
        lh: '1.9',
        margin: 'normal',
        createdAt: now(),
        updatedAt: now(),
        ...patch,
      }
      db.docs.unshift(d)
      for (const t of d.tags) if (!db.tags.includes(t)) db.tags.push(t)
      if (d.group && !db.groups.includes(d.group)) db.groups.push(d.group)
      return d
    })
    return json(res, 200, { ok: true, doc })
  }

  if (seg[0] === 'docs' && seg.length === 2 && (method === 'PUT' || method === 'PATCH')) {
    const body = await readJsonBody(req)
    const patch = cleanDocPatch(body)
    const doc = await mutateDb(db => {
      const d = db.docs.find(x => x.id === seg[1])
      if (!d) throw new ApiError(404, '文档不存在')
      Object.assign(d, patch, { updatedAt: now() })
      for (const t of d.tags || []) if (!db.tags.includes(t)) db.tags.push(t)
      if (d.group && !db.groups.includes(d.group)) db.groups.push(d.group)
      return d
    })
    return json(res, 200, { ok: true, doc })
  }

  if (seg[0] === 'docs' && seg.length === 2 && method === 'DELETE') {
    await mutateDb(db => {
      const i = db.docs.findIndex(d => d.id === seg[1])
      if (i < 0) throw new ApiError(404, '文档不存在')
      db.docs.splice(i, 1)
    })
    return json(res, 200, { ok: true })
  }

  if (seg[0] === 'meta' && method === 'POST') {
    const body = await readJsonBody(req)
    const out = await mutateDb(db => {
      if (Array.isArray(body.groups)) {
        db.groups = [...new Set(body.groups.map(g => String(g || '').trim()).filter(Boolean))].slice(0, 50)
        if (body.groupColors && typeof body.groupColors === 'object' && !Array.isArray(body.groupColors)) {
          const colors = {}
          for (const [k, v] of Object.entries(body.groupColors).slice(0, 50)) {
            if (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v)) colors[String(k).slice(0, 40)] = v
          }
          db.groupColors = colors
        }
      }
      if (Array.isArray(body.tags)) {
        db.tags = [...new Set(body.tags.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 100)
      }
      if (typeof body.theme === 'string' && THEMES.includes(body.theme)) db.theme = body.theme
      return { groups: db.groups, tags: db.tags, groupColors: db.groupColors || {}, theme: db.theme || 'ink' }
    })
    return json(res, 200, { ok: true, ...out })
  }

  return json(res, 404, { ok: false, error: 'not found' })
}

/* ------------------------------ ui serving ------------------------------ */

function uiResponseHeaders(html) {
  const hashes = []
  const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi
  let m
  while ((m = re.exec(html))) {
    const hash = crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')
    hashes.push(`'sha256-${hash}'`)
  }
  const scriptSrc = hashes.length ? hashes.join(' ') : "'none'"
  const csp = [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ')
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
}

function injectToken(html) {
  // The page reads this meta tag to authorise its API calls. The token changes every host start.
  return html.replace(/<head(\s[^>]*)?>/i, m => `${m}\n<meta name="doclib-token" content="${API_TOKEN}">`)
}

let uiTemplateCache = null // { stamp, html, headers }: token already injected, CSP hash computed once per UI revision

async function loadUiTemplate() {
  const st = await fs.stat(UI_FILE)
  const stamp = `${st.mtimeMs}:${st.size}`
  if (uiTemplateCache && uiTemplateCache.stamp === stamp) return uiTemplateCache
  const html = injectToken(await fs.readFile(UI_FILE, 'utf8'))
  uiTemplateCache = { stamp, html, headers: uiResponseHeaders(html) }
  return uiTemplateCache
}

/** Inline one document into a standalone editor page so its first frame already shows the editor (no /state roundtrip). */
async function uiBootMeta(ctx, docId) {
  try {
    const db = await loadDb()
    const doc = db.docs.find(d => d.id === docId)
    if (!doc) return ''
    const b64 = Buffer.from(JSON.stringify(editorBootData(ctx, db, doc)), 'utf8').toString('base64')
    return `<meta name="doclib-boot" content="${b64}">`
  } catch (err) {
    console.warn('[dsh-doclib] editor prefill skipped:', err && err.message)
    return ''
  }
}

/* ------------------------------ plugin entry ------------------------------ */

export function apply(ctx) {
  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      auth: 'anonymous',
      handler: async (req, res) => {
        try {
          if (!requestAllowed(req)) {
            if ((req.method || '').toUpperCase() === 'OPTIONS') { res.writeHead(403); res.end(); return }
            return json(res, 403, { ok: false, error: 'forbidden' })
          }
          const url = new URL(req.url || '/', 'http://127.0.0.1')
          const pathname = url.pathname
          // UI document (served to the main-panel iframe)
          if (pathname === ROUTE_PREFIX + '/ui' || pathname === ROUTE_PREFIX + '/ui/' || pathname === ROUTE_PREFIX + '/ui/index.html') {
            try {
              const tpl = await loadUiTemplate()
              let html = tpl.html
              const docId = url.searchParams.get('doc')
              if (docId) {
                const boot = await uiBootMeta(ctx, docId)
                if (boot) html = html.replace(/<head(\s[^>]*)?>/i, m => `${m}\n${boot}`)
              }
              const buf = Buffer.from(html, 'utf8')
              res.writeHead(200, { ...tpl.headers, 'Content-Length': buf.length })
              res.end((req.method || 'GET').toUpperCase() === 'HEAD' ? undefined : buf)
            } catch (err) {
              const msg = Buffer.from('doclib UI not found', 'utf8')
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': msg.length })
              res.end(msg)
            }
            return
          }
          if (pathname === API_PREFIX || pathname.startsWith(API_PREFIX + '/')) {
            if ((req.method || '').toUpperCase() === 'OPTIONS') return json(res, 403, { ok: false, error: 'forbidden' })
            if (!tokenOk(req)) return json(res, 401, { ok: false, error: 'unauthorized' })
            const sub = pathname.slice(API_PREFIX.length)
            await handle(ctx, req, res, sub, url.searchParams)
            return
          }
          json(res, 404, { ok: false, error: 'not found' })
        } catch (err) {
          const status = err && Number.isInteger(err.status) ? err.status : 500
          if (status >= 500) console.error('[dsh-doclib] request failed:', err)
          if (!res.headersSent) json(res, status, { ok: false, error: err && err.message ? err.message : String(err) })
          else { try { res.end() } catch {} }
        }
      },
    })
    console.log('[dsh-doclib] host plugin loaded; api at', API_PREFIX, '; data dir:', DATA_DIR)
    return dispose
  }, 'dsh-doclib routes')

  // 工作区里出现新的 / 被改动的 .docx（比如 AI 用脚本写出的 Word 文档）→ 自动归档进文档库
  ctx.effect(() => {
    let busy = false
    let disposed = false
    const tick = async () => {
      if (busy || disposed) return
      busy = true
      try { await scanWorkspaceDocx() } catch (err) { console.error('[dsh-doclib] workspace scan failed:', err && err.message) } finally { busy = false }
    }
    tick()
    const timer = setInterval(tick, SCAN_INTERVAL_MS)
    if (typeof timer.unref === 'function') timer.unref()
    return () => { disposed = true; clearInterval(timer) }
  }, 'dsh-doclib workspace watcher')

  // Agent 工具：让模型在写出成型文档时直接将其存入文档库
  ctx.effect(() => {
    const tools = ctx.get('tools')
    if (!tools || typeof tools.register !== 'function') {
      console.warn('[dsh-doclib] tools service unavailable; doclib_save tool not registered')
      return () => {}
    }
    return tools.register(doclibSaveTool)
  }, 'dsh-doclib agent tool')
}

const doclibSaveTool = defineTool({
  name: 'doclib_save',
  description: '把一篇成型的文档存入用户的「文档库」（DeepSeek Harness 内置文档库，用户可在其中以类 WPS 界面打开、排版、继续编辑）。当你为用户写出了一篇完整的文章、报告、通知、方案、总结、故事、书信等值得保存的文档时，或用户要求“存到文档库 / 保存到文档库 / 放进文档库”时，调用本工具。正文用 Markdown 或纯文本即可。分组与标签由用户自己在文档库里管理，不需要也不能由你指定。',
  parameters: {
    title: { type: 'string', required: true, description: '文档标题' },
    content: { type: 'string', required: true, description: '文档正文，可用 Markdown（# 小标题、- 列表、1. 有序列表、**加粗**、> 引用）或纯文本' },
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', required: true },
        title: { type: 'string', required: true },
      },
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: `已存入文档库：《${value.title}》（文档 ID：${value.id}）。用户可以打开文档库查看并继续编辑。` }],
  },
  async execute(args) {
    const title = String(args.title || '').trim().slice(0, 120) || '未命名文档'
    const content = String(args.content || '')
    const doc = await addDocRecord({ title, content: htmlFromPlainText(title, content), source: 'ai', via: 'tool', tags: [], group: '' })
    console.log('[dsh-doclib] doclib_save ->', doc.id, title)
    return { id: doc.id, title: doc.title }
  },
})
