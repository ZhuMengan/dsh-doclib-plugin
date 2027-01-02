// Host-side tests for dsh-doclib-plugin with a fake cordis ctx (no DSH runtime needed).
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.env.DOCLIB_NO_BROWSER = '1' // never launch a real browser window from tests
const TMP = await fsp.mkdtemp(path.join(os.tmpdir(), 'doclib-test-'))
process.env.DSH_HOME = path.join(TMP, 'dsh')
process.env.DSH_WORKSPACE_ROOT = path.join(TMP, 'ws')
const DATA_DIR = path.join(process.env.DSH_HOME, 'doclib')
const DB_FILE = path.join(DATA_DIR, 'library.json')
await fsp.mkdir(process.env.DSH_WORKSPACE_ROOT, { recursive: true })

let failed = 0
function check(name, cond, extra) {
  if (cond) console.log('PASS', name)
  else { failed++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : '') }
}

const mod = await import(pathToFileURL(path.join(PLUGIN, 'lib/index.js')).href)
const require2 = createRequire(path.join(PLUGIN, 'package.json'))
const JSZip = require2('jszip')
async function makeDocx(target) {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.folder('_rels').file('.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.folder('word').file('document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>自动归档测试正文</w:t></w:r></w:p></w:body></w:document>')
  fs.writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer' }))
}
await makeDocx(path.join(process.env.DSH_WORKSPACE_ROOT, 'watcher.docx'))
let handler = null
let routeDisposed = false
let tool = null
let toolDisposed = false
const disposers = []
const aiQueue = []
const mockLlm = {
  async prepareCall(config) {
    return {
      config,
      stream(options) {
        const next = aiQueue.shift()
        return (async function* () {
          if (!next) throw new Error('mock llm: empty queue')
          if (typeof next === 'function') { yield* next(options); return }
          const text = String(next)
          const mid = Math.max(1, Math.floor(text.length / 2))
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: text.slice(0, mid) }
          yield { type: 'text-delta', index: 0, text: text.slice(mid) }
          yield { type: 'block-end', index: 0, block: { type: 'text', text } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
  },
}
const ctx = {
  effect(fn, label) {
    const d = fn()
    disposers.push({ label, d })
  },
  webServer: { register(opts) { handler = opts.handler; return () => { routeDisposed = true } } },
  get(name) {
    if (name === 'tools') return { register(t) { tool = t; return () => { toolDisposed = true } } }
    if (name === 'llm') return mockLlm
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'mock-model' }) }
    return undefined
  },
}
mod.apply(ctx)

async function call({ method = 'GET', url, headers = {}, body, abortAfter }) {
  const chunks = body == null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return await new Promise((resolve, reject) => {
    let status = 0
    let resHeaders = {}
    let text = ''
    let settled = false
    const listeners = {}
    const finish = extra => { if (settled) return; settled = true; resolve({ status, headers: resHeaders, text, ...extra }) }
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader(k, v) { resHeaders[k.toLowerCase()] = v },
      writeHead(s, h) { status = s; for (const [k, v] of Object.entries(h || {})) resHeaders[k.toLowerCase()] = v; this.headersSent = true; return this },
      write(d) { text += Buffer.isBuffer(d) ? d.toString('utf8') : String(d); return true },
      on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return this },
      once(ev, fn) { return this.on(ev, fn) },
      emit(ev) { for (const fn of (listeners[ev] || [])) fn() },
      end(d) {
        if (d) text += Buffer.isBuffer(d) ? d.toString('utf8') : String(d)
        this.writableEnded = true
        finish({ ended: true })
      },
    }
    if (abortAfter != null) setTimeout(() => res.emit('close'), abortAfter)
    Promise.resolve(handler(req, res)).then(() => finish({ ended: res.writableEnded })).catch(reject)
  })
}
const H = { host: '127.0.0.1:1950' }
const HOST = { ...H, origin: 'dsh-app://app', 'sec-fetch-site': 'same-origin' }

/* ---- 1. UI page & guards ---- */
const ui = await call({ url: '/doclib/ui?embed=1', headers: H })
check('ui 200', ui.status === 200, ui.status)
const csp = ui.headers['content-security-policy'] || ''
check('ui has CSP with script hash', /script-src 'sha256-[A-Za-z0-9+/=]+'/.test(csp), csp.slice(0, 120))
check('ui CSP locks default-src none + base/form/object', /default-src 'none'/.test(csp) && /base-uri 'none'/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'self'/.test(csp))
const tokenMatch = /<meta name="doclib-token" content="([0-9a-f]{48})">/.exec(ui.text)
check('ui carries per-process token meta', !!tokenMatch)
const token = tokenMatch ? tokenMatch[1] : ''
check('ui nosniff', ui.headers['x-content-type-options'] === 'nosniff')

const noTok = await call({ url: '/doclib/api/state', headers: H })
check('api without token -> 401', noTok.status === 401, noTok.status)
const badTok = await call({ url: '/doclib/api/state', headers: { ...H, 'x-doclib-token': 'x'.repeat(48) } })
check('api with wrong token -> 401', badTok.status === 401, badTok.status)
const evilOrigin = await call({ url: '/doclib/api/state', headers: { ...H, origin: 'https://evil.example', 'x-doclib-token': token } })
check('api with foreign Origin -> 403', evilOrigin.status === 403, evilOrigin.status)
const evilHost = await call({ url: '/doclib/api/state', headers: { host: 'evil.example', 'x-doclib-token': token } })
check('api with foreign Host -> 403', evilHost.status === 403, evilHost.status)
const crossSite = await call({ url: '/doclib/api/state', headers: { ...H, 'sec-fetch-site': 'cross-site', 'x-doclib-token': token } })
check('api cross-site -> 403', crossSite.status === 403, crossSite.status)
const ok = await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })
check('api with token ok', ok.status === 200 && JSON.parse(ok.text).ok === true, ok.status)
check('state has schema-backed fresh db', JSON.parse(ok.text).docs.length === 0)
check('state ships default theme ink', JSON.parse(ok.text).theme === 'ink', JSON.parse(ok.text).theme)
const opt = await call({ method: 'OPTIONS', url: '/doclib/api/state', headers: { ...HOST, origin: 'https://evil.example' } })
check('OPTIONS -> 403', opt.status === 403, opt.status)

/* ---- 2. sanitizer on writes ---- */
const A = { ...HOST, 'x-doclib-token': token, 'content-type': 'application/json' }
const evil = [
  '<h1>标题</h1>',
  '<p class="doc-meta" onclick="alert(1)" style="text-align:center;background:url(javascript:alert(1))">副题</p>',
  '<script>window.pwn=1</script>',
  '<img src=x onerror="alert(2)">',
  '<a href="javascript:alert(3)">坏链</a>',
  '<a href="&#106;avascript:alert(4)">坏链2</a>',
  '<a href="https://example.com/x" onclick="x()">好链</a>',
  '<iframe src="https://evil.example"></iframe>',
  '<svg onload="alert(5)"><p>svg内</p></svg>',
  '<p style="font-family:SimSun;font-size:18px;color:#ff0000;position:fixed;background-color:rgb(1,2,3)">样式段</p>',
  '<p style="width:expression(alert(1))">表达式</p>',
  '<div><blockquote><b>引</b><i>斜</i></blockquote></div>',
  '<scr<script>ipt>alert(6)</script>',
  '<!-- comment -->',
].join('')

const created = await call({ method: 'POST', url: '/doclib/api/docs', headers: A, body: { title: '安全测试', content: evil, tags: ['t1'] } })
check('POST docs ok', created.status === 200, created.status)
const doc = JSON.parse(created.text).doc
const c = doc.content; if (process.env.DEBUG_TEST) console.log("CONTENT:", c)
check('script dropped', !/<script/i.test(c) && !c.includes('window.pwn'))
check('event handlers dropped', !/\son\w+\s*=/i.test(c))
check('javascript: href dropped', !/javascript:/i.test(c))
check('iframe/svg/img dropped with content', !/<iframe/i.test(c) && !/<svg/i.test(c) && !/<img/i.test(c) && !c.includes('svg内'))
check('safe link kept + hardened', /<a href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer nofollow">好链<\/a>/.test(c), c.match(/<a[^>]*>好链<\/a>/))
check('unsafe links kept as text only', /<a>坏链<\/a>/.test(c) && /<a>坏链2<\/a>/.test(c))
check('class whitelist kept', /<p class="doc-meta" style="text-align:center">副题<\/p>/.test(c), c.slice(0, 220))
check('style whitelist kept, position dropped', /style="font-family:SimSun;font-size:18px;color:#ff0000;background-color:rgb\(1,2,3\)"/.test(c), c.match(/样式段/))
check('expression dropped', /<p>表达式<\/p>/.test(c), c.match(/<p[^>]*>表达式/))
check('allowed structure kept', /<div><blockquote><b>引<\/b><i>斜<\/i><\/blockquote><\/div>/.test(c))
check('nested <script> payload does not produce a script element', !/<script/i.test(c) && !/<scr</i.test(c), c.slice(-80))

/* ---- 2b. images & tables in the sanitizer ---- */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const rich = await call({ method: 'POST', url: '/doclib/api/docs', headers: A, body: { title: '图文表格', content: [
  '<p><img src="' + PNG + '" width="120" height="90" alt="小图" onerror="alert(1)" style="border:1px solid #ccc;position:fixed"></p>',
  '<p><img src="https://evil.example/x.png" alt="远程图"></p>',
  '<p><img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" alt="svg"></p>',
  '<table onclick="x()"><tr><th colspan="2" style="background-color:#eee;padding:4px">表头</th></tr><tr><td rowspan="2" style="border:1px solid #ccc;position:fixed">甲</td><td><script>bad()</script>乙</td></tr></table>',
].join('') } })
const rdoc = JSON.parse(rich.text).doc
check('safe data image kept + attrs cleaned', rdoc && rdoc.content.includes('<img src="' + PNG + '" alt="小图" width="120" height="90" style="border:1px solid #ccc">') && !/onerror|position:fixed/i.test(rdoc.content), rdoc && rdoc.content.slice(0, 300))
check('remote & svg images dropped', !/evil\.example|svg\+xml/i.test(rdoc.content))
check('table structure + colspan kept, rowspan/handlers dropped', /<table><tr><th colspan="2" style="background-color:#eee;padding:4px">表头<\/th><\/tr><tr><td style="border:1px solid #ccc">甲<\/td><td>乙<\/td><\/tr><\/table>/.test(rdoc.content), rdoc.content.slice(-320))

const huge = await call({ method: 'POST', url: '/doclib/api/docs', headers: A, body: { title: '超长', content: '<p>' + 'a'.repeat(8_100_000) + '</p>' } })
const hugeDoc = JSON.parse(huge.text).doc
check('content truncated to MAX_CONTENT_CHARS', huge.status === 200 && hugeDoc.content.length <= 8_000_000 && hugeDoc.content.length > 7_000_000, hugeDoc.content.length)

const upd = await call({ method: 'PUT', url: '/doclib/api/docs/' + doc.id, headers: A, body: { title: '安全测试改', content: '<p>改过后</p><script>bad()</script>' } })
check('PUT sanitiser applies', upd.status === 200 && JSON.parse(upd.text).doc.content === '<p>改过后</p>', upd.text.slice(0, 160))
const miss = await call({ method: 'PUT', url: '/doclib/api/docs/nope', headers: A, body: { title: 'x' } })
check('PUT missing -> 404', miss.status === 404, miss.status)

/* ---- 3. atomic write artefacts: schemaVersion + backups ---- */
const raw1 = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
check('db has schemaVersion 1', raw1.schemaVersion === 1)
check('previous version kept as .bak', fs.existsSync(DB_FILE + '.bak'))
const backupFiles = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter(f => /^library-\d{4}-\d{2}-\d{2}\.json$/.test(f))
check('daily backup exists', backupFiles.length === 1, backupFiles)
check('lock file released after write', !fs.existsSync(path.join(DATA_DIR, 'library.lock')))

/* ---- 4. corrupt library recovery ---- */
const beforeCorrupt = JSON.parse((await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })).text)
await fsp.writeFile(DB_FILE, '{"docs": [broken', 'utf8')
const recovered = await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })
const recJson = JSON.parse(recovered.text)
check('recovers from .bak when library.json corrupt', recovered.status === 200 && recJson.docs.length >= 1, { status: recovered.status, docs: recJson.docs && recJson.docs.length })
check('corrupt file kept aside', fs.readdirSync(DATA_DIR).some(f => /^library\.corrupt-\d+\.json$/.test(f)))
check('library.json rewritten valid', (() => { try { JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); return true } catch { return false } })())

/* ---- 5. stale lock is broken ---- */
// The workspace watcher may hold/release the lock concurrently; retry if it unlinks our fake lock file.
const fakeLock = path.join(DATA_DIR, 'library.lock')
let fakeLockReady = false
for (let attempt = 0; attempt < 20 && !fakeLockReady; attempt++) {
  await fsp.writeFile(fakeLock, '99999 0', 'utf8')
  const old = new Date(Date.now() - 60_000)
  try { await fsp.utimes(fakeLock, old, old); fakeLockReady = true } catch (err) { if (!err || err.code !== 'ENOENT') throw err; await new Promise(r => setTimeout(r, 80)) }
}
check('stale lock fixture prepared', fakeLockReady)
const afterStale = await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { tags: ['t1', 't2'] } })
check('stale lock broken and request succeeds', afterStale.status === 200, afterStale.status)
check('lock removed after stale recovery', !fs.existsSync(path.join(DATA_DIR, 'library.lock')))

/* ---- 5b. colour theme preference ---- */
const metaTheme = await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { theme: 'pine' } })
check('meta saves valid theme', metaTheme.status === 200 && JSON.parse(metaTheme.text).theme === 'pine', metaTheme.text.slice(0, 160))
const stTheme = JSON.parse((await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })).text)
check('state reflects saved theme', stTheme.theme === 'pine', stTheme.theme)
const metaBadTheme = await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { theme: 'neon', tags: ['t3'] } })
check('meta ignores unknown theme and keeps current', metaBadTheme.status === 200 && JSON.parse(metaBadTheme.text).theme === 'pine' && JSON.parse(metaBadTheme.text).tags.includes('t3'), metaBadTheme.text.slice(0, 160))
const metaKeepTheme = await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { groups: ['甲'] } })
check('meta without theme keeps saved theme', JSON.parse(metaKeepTheme.text).theme === 'pine', metaKeepTheme.text.slice(0, 160))
await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { theme: 'ink' } })

/* ---- 6. doclib_save tool sanitises ---- */
check('tool registered', !!tool && tool.name === 'doclib_save')
const toolOut = await tool.execute({ title: 'AI 安全', content: '<p onclick="alert(1)">正文</p><script>alert(2)</script><a href="javascript:alert(3)">链接</a>' })
const st2 = JSON.parse((await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })).text)
const aiDoc = st2.docs.find(d => d.id === toolOut.id)
check('tool stored sanitised html', aiDoc && !/onclick|<script|javascript:/i.test(aiDoc.content) && aiDoc.content.includes('正文'), aiDoc && aiDoc.content.slice(0, 200))

/* ---- 7. workspace docx watcher (the docx was created before apply; startup tick archives it) ---- */
await new Promise(r => setTimeout(r, 2500))
const st3 = JSON.parse((await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })).text)
const wdoc = st3.docs.find(d => d.srcFile && d.srcFile.endsWith('watcher.docx'))
check('workspace docx auto-archived', !!wdoc && wdoc.content.includes('自动归档测试正文') && wdoc.tags.length === 0, wdoc && wdoc.title)

/* ---- 8. schema from the future is refused ---- */
// Write the out-of-band fixtures atomically (tmp + rename) so the background workspace
// watcher never reads a half-written library.json and mistakes it for a corrupt file.
const writeDbAtomic = async text => {
  const tmp = DB_FILE + '.test-' + process.pid + '.tmp'
  await fsp.writeFile(tmp, text, 'utf8')
  await fsp.rename(tmp, DB_FILE)
}
const good = fs.readFileSync(DB_FILE, 'utf8')
await writeDbAtomic(JSON.stringify({ schemaVersion: 99, docs: [] }))
const futureGet = await call({ url: '/doclib/api/state', headers: { ...HOST, 'x-doclib-token': token } })
const futurePost = await call({ method: 'POST', url: '/doclib/api/docs', headers: A, body: { title: 'x' } })
check('future schema refused on read (409)', futureGet.status === 409, futureGet.status)
check('future schema refused on write (409)', futurePost.status === 409, futurePost.status)
await writeDbAtomic(good)

/* ---- 9. real .docx export ---- */
const exportBody = {
  title: '秋日书简', options: { indent: true, lh: '1.9', margin: 'normal' },
  content: '<h1>秋日书简</h1><p class="doc-meta">梦安</p><p>你好，<strong>老朋友</strong>。</p><ul><li>甲</li><li>乙</li></ul><blockquote><p>引文</p></blockquote><table><tr><th>项目</th><th>金额</th></tr><tr><td>书</td><td>30</td></tr></table><p><img src="' + PNG + '" width="120" height="90" alt="小图"></p><p>见 <a href="https://example.com">链接</a></p><script>bad()</script>',
}
const exp = await call({ method: 'POST', url: '/doclib/api/export', headers: A, body: exportBody })
const expJson = JSON.parse(exp.text)
check('export ok', exp.status === 200 && expJson.ok === true && expJson.filename === '秋日书简.docx' && /wordprocessingml/.test(expJson.mime || ''), exp.text.slice(0, 160))
const docxBuf = Buffer.from(expJson.dataBase64 || '', 'base64')
check('export is a PK zip', docxBuf.length > 2000 && docxBuf.toString('latin1', 0, 2) === 'PK', docxBuf.length)
const mammothMod = await import('mammoth')
const mammoth = mammothMod.default || mammothMod
const back = await mammoth.convertToHtml({ buffer: docxBuf })
check('docx roundtrip: heading/meta/format/table/image/link', /<h1>秋日书简<\/h1>/.test(back.value) && back.value.includes('梦安') && back.value.includes('<strong>老朋友</strong>') && /<table>/.test(back.value) && back.value.includes('data:image/png;base64') && /href="https:\/\/example\.com"/.test(back.value), back.value.slice(0, 300))
check('docx roundtrip: lists kept, script dropped', /<ul><li>甲<\/li><li>乙<\/li><\/ul>/.test(back.value) && !back.value.includes('bad()'))
const expBad = await call({ method: 'POST', url: '/doclib/api/export', headers: A, body: { title: 'x', content: 12345 } })
check('export tolerates odd content', expBad.status === 200 && JSON.parse(expBad.text).ok === true)

/* ---- 9c. Markdown import / export ---- */
const mdSource = [
  '---', 'title: 忽略', '---',
  '# 秋日札记', '',
  '第一段含 **加粗**、*斜体*、`行内代码` 与 [链接](https://example.com/x)。', '同段第二行。', '[~~旧~~*强调*链接](https://example.com/y) 与 ![图](https://example.com/a.png)。', '',
  '## 小标题', '',
  '> 引用一句', '',
  '- 条目一', '- 条目二', '',
  '1. 第一', '2. 第二', '',
  '```js', 'const a = 1 < 2', '```', '',
  '| 项目 | 金额 |', '| :--- | ---: |', '| 书 | 30 |', '',
  '<script>alert(1)</script>',
].join('\n')
const mdi = await call({ method: 'POST', url: '/doclib/api/import', headers: A, body: { filename: '秋日札记.md', dataBase64: Buffer.from(mdSource).toString('base64') } })
const mdiJ = JSON.parse(mdi.text)
check('md import ok + title from h1', mdi.status === 200 && mdiJ.ok === true && mdiJ.title === '秋日札记', mdi.text.slice(0, 200))
check('md import headings/format/lists/table/code/quote/link', /<h1>秋日札记<\/h1>/.test(mdiJ.content) && /<h2>小标题<\/h2>/.test(mdiJ.content) && /<strong>加粗<\/strong>/.test(mdiJ.content) && /<em>斜体<\/em>/.test(mdiJ.content) && /<code>行内代码<\/code>/.test(mdiJ.content) && /<ul><li>条目一<\/li><li>条目二<\/li><\/ul>/.test(mdiJ.content) && /<ol><li>第一<\/li><li>第二<\/li><\/ol>/.test(mdiJ.content) && /<blockquote>/.test(mdiJ.content) && /<pre><code class="language-js">const a = 1 &lt; 2<\/code><\/pre>/.test(mdiJ.content) && /<table><thead><tr><th[^>]*>项目<\/th>.*<\/table>/.test(mdiJ.content) && /href="https:\/\/example\.com\/x"/.test(mdiJ.content) && /<a href="https:\/\/example\.com\/y"[^>]*><s>旧<\/s><em>强调<\/em>链接<\/a>/.test(mdiJ.content) && /<a href="https:\/\/example\.com\/a\.png"[^>]*>图<\/a>/.test(mdiJ.content), mdiJ.content && mdiJ.content.slice(0, 400))
check('md import drops scripts', !/alert\(1\)<\/script/i.test(mdiJ.content) && !/<script/i.test(mdiJ.content))
const mdNoH1 = await call({ method: 'POST', url: '/doclib/api/import', headers: A, body: { filename: '无标题.md', dataBase64: Buffer.from('只有正文').toString('base64') } })
check('md import without h1 uses filename title', JSON.parse(mdNoH1.text).title === '无标题' && JSON.parse(mdNoH1.text).content.includes('<h1>无标题</h1>'))
const badExt = await call({ method: 'POST', url: '/doclib/api/import', headers: A, body: { filename: 'x.pdf', dataBase64: Buffer.from('x').toString('base64') } })
check('import rejects unsupported ext', JSON.parse(badExt.text).ok === false && /docx/.test(JSON.parse(badExt.text).error))

const mdx = await call({ method: 'POST', url: '/doclib/api/export-md', headers: A, body: { title: '秋日/札记', content: exportBody.content } })
const mdxJ = JSON.parse(mdx.text)
const mdOut = Buffer.from(mdxJ.dataBase64 || '', 'base64').toString('utf8')
check('md export ok + safe filename + mime', mdx.status === 200 && mdxJ.ok === true && mdxJ.filename === '秋日 札记.md' && /text\/markdown/.test(mdxJ.mime || ''), mdx.text.slice(0, 160))
check('md export keeps heading/format/list/table/quote/link/image', /^# 秋日书简$/m.test(mdOut) && /\*\*老朋友\*\*/.test(mdOut) && /- 甲\n- 乙/.test(mdOut) && /^> 引文$/m.test(mdOut) && /\| 项目 \| 金额 \|/.test(mdOut) && /\[链接\]\(https:\/\/example\.com\)/.test(mdOut) && /!\[小图\]\(data:image\/png;base64,/.test(mdOut) && !/bad\(\)/.test(mdOut), mdOut.slice(0, 400))

/* ---- 9c2. extended Markdown syntax (0.1.3) ---- */
const mdExtra = [
  'Setext 大标题',
  '============',
  '',
  '副标题 Setext',
  '------------',
  '',
  '##### 五级标题',
  '',
  '###### 六级标题',
  '',
  '段落含 ~下标~ 与 ^上标^，还有 ~~删除~~ 和 **粗体**，访问 https://example.com/a?b=1&c=2。',
  '',
  '参考链接 [说明][ref1] 与 [ref2] 以及 ![图][pic1]。',
  '',
  '[ref1]: https://example.com/ref1 "标题一"',
  '[ref2]: https://example.com/ref2',
  '[pic1]: https://example.com/pic.png',
  '',
  '    缩进代码 <tag>',
  '',
  '- [ ] 待办一',
  '- [x] 已完成二',
  '- 普通项',
  '',
  '```python',
  'print(1 < 2)',
  '```',
  '',
  '| 左 | 中 | 右 |',
  '| :--- | :---: | ---: |',
  '| a | b | c |',
  '',
  '实体 &amp; &lt;tag&gt; 结束',
].join('\n')
const mde = await call({ method: 'POST', url: '/doclib/api/import', headers: A, body: { filename: '新语法.md', dataBase64: Buffer.from(mdExtra).toString('base64') } })
const mdeJ = JSON.parse(mde.text)
const mdeC = mdeJ.content || ''
check('md extra: setext + h5/h6 headings', /<h1>Setext 大标题<\/h1>/.test(mdeC) && /<h2>副标题 Setext<\/h2>/.test(mdeC) && /<h5>五级标题<\/h5>/.test(mdeC) && /<h6>六级标题<\/h6>/.test(mdeC), mdeC.slice(0, 300))
check('md extra: sub/sup/strike/bare url', /<sub>下标<\/sub>/.test(mdeC) && /<sup>上标<\/sup>/.test(mdeC) && /<s>删除<\/s>/.test(mdeC) && /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2"[^>]*>https:\/\/example\.com\/a\?b=1&amp;c=2<\/a>/.test(mdeC), mdeC.match(/<p>段落.*?<\/p>/)?.[0])
check('md extra: reference links & shortcut & promoted image link', /<a href="https:\/\/example\.com\/ref1"[^>]*>说明<\/a>/.test(mdeC) && /<a href="https:\/\/example\.com\/ref2"[^>]*>ref2<\/a>/.test(mdeC) && /<a href="https:\/\/example\.com\/pic\.png"[^>]*>图<\/a>/.test(mdeC), mdeC.match(/参考链接.*?<\/p>/)?.[0])
check('md extra: task list items', /<ul><li>☐ 待办一<\/li><li>☑ 已完成二<\/li><li>普通项<\/li><\/ul>/.test(mdeC), mdeC.match(/<ul>.*?<\/ul>/)?.[0])
check('md extra: indented code + fenced language', /<pre><code>缩进代码 &lt;tag&gt;<\/code><\/pre>/.test(mdeC) && /<pre><code class="language-python">print\(1 &lt; 2\)<\/code><\/pre>/.test(mdeC), mdeC.match(/<pre>.*?<\/pre>/g))
check('md extra: table alignment styles', /<th style="text-align:left">左<\/th>/.test(mdeC) && /<th style="text-align:center">中<\/th>/.test(mdeC) && /<th style="text-align:right">右<\/th>/.test(mdeC) && /<td style="text-align:center">b<\/td>/.test(mdeC), mdeC.match(/<table>.*?<\/table>/)?.[0])
check('md extra: entities decoded then re-escaped', /<p>实体 &amp; &lt;tag&gt; 结束<\/p>/.test(mdeC) && !/&amp;amp;/.test(mdeC), mdeC.slice(-160))
check('md extra: reference definitions not rendered as text', !/\[ref1\]:/.test(mdeC) && !/\[pic1\]:/.test(mdeC))

const mdExtraExport = await call({ method: 'POST', url: '/doclib/api/export-md', headers: A, body: {
  title: '新语法导出',
  content: '<h1>新语法导出</h1><h4>四级</h4><h5>五级</h5><h6>六级</h6><p>H<sub>2</sub>O 与 x<sup>2</sup>，还有 <s>旧</s> 与 <a href="https://example.com/x">链接</a>。</p>' +
    '<ul><li>☐ 待办</li><li>☑ 完成</li><li>普通</li></ul>' +
    '<pre><code class="language-js">const a = 1 &lt; 2</code></pre>' +
    '<table><thead><tr><th style="text-align:left">左</th><th style="text-align:center">中</th><th style="text-align:right">右</th></tr></thead><tbody><tr><td style="text-align:left">a</td><td style="text-align:center">b</td><td style="text-align:right">c</td></tr></tbody></table>',
} })
const mdeOut = Buffer.from(JSON.parse(mdExtraExport.text).dataBase64 || '', 'base64').toString('utf8')
check('md export: h4/h5/h6 headings', /^#### 四级$/m.test(mdeOut) && /^##### 五级$/m.test(mdeOut) && /^###### 六级$/m.test(mdeOut), mdeOut.slice(0, 200))
check('md export: sub/sup keep syntax', /H~2~O/.test(mdeOut) && /x\^2\^/.test(mdeOut) && /~~旧~~/.test(mdeOut), mdeOut)
check('md export: task list checkboxes', /^- \[ \] 待办$/m.test(mdeOut) && /^- \[x\] 完成$/m.test(mdeOut) && /^- 普通$/m.test(mdeOut), mdeOut)
check('md export: fenced code language', /^```js\nconst a = 1 < 2\n```$/m.test(mdeOut), mdeOut)
check('md export: table alignment markers', /\| :--- \| :---: \| ---: \|/.test(mdeOut), mdeOut.split('\n').filter(l => l.startsWith('|')).join('\n'))

/* ---- 9d. open editor in a new window ---- */
const owMissing = await call({ method: 'POST', url: '/doclib/api/open-window', headers: A, body: { docId: 'nope' } })
check('open-window missing doc -> 404', owMissing.status === 404, owMissing.status)
const ow = await call({ method: 'POST', url: '/doclib/api/open-window', headers: A, body: { docId: doc.id } })
const owJ = JSON.parse(ow.text)
check('open-window returns standalone editor url', ow.status === 200 && owJ.ok === true && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/doclib\/ui\?doc=/.test(owJ.url) && owJ.url.includes(encodeURIComponent(doc.id)) && owJ.skipped === true, ow.text.slice(0, 220))
const owNoTok = await call({ method: 'POST', url: '/doclib/api/open-window', headers: H, body: { docId: doc.id } })
check('open-window requires token', owNoTok.status === 401, owNoTok.status)
const owUi = await call({ url: '/doclib/ui?doc=' + encodeURIComponent(doc.id), headers: H })
check('standalone editor page served with token + standalone hooks', owUi.status === 200 && /<meta name="doclib-token"/.test(owUi.text) && owUi.text.includes('body.standalone') && owUi.text.includes("api('/open-window'"), owUi.status)
check('standalone page ships an inline favicon for the app window', /<link rel="icon"[^>]*href="data:image\/svg\+xml,/.test(owUi.text))
const bootMatch = /<meta name="doclib-boot" content="([A-Za-z0-9+/=]+)">/.exec(owUi.text)
const bootJ = bootMatch ? JSON.parse(Buffer.from(bootMatch[1], 'base64').toString('utf8')) : {}
check('standalone editor page inlines only that document + theme meta', !!bootJ.doc && bootJ.doc.id === doc.id && bootJ.doc.content === doc.content && bootJ.theme === 'ink' && Array.isArray(bootJ.groups) && Array.isArray(bootJ.tags) && bootJ.ai && typeof bootJ.ai.available === 'boolean' && !('docs' in bootJ), Object.keys(bootJ))
const owUiCached = await call({ url: '/doclib/ui?doc=' + encodeURIComponent(doc.id), headers: H })
const bootMatch2 = /<meta name="doclib-boot" content="([A-Za-z0-9+/=]+)">/.exec(owUiCached.text)
check('prefilled editor page is stable across requests (cached template + CSP)', owUiCached.status === 200 && !!bootMatch2 && bootMatch2[1] === (bootMatch && bootMatch[1]) && /default-src 'none'/.test(String(owUiCached.headers['content-security-policy'] || '')), owUiCached.status)
const plainUi = await call({ url: '/doclib/ui?embed=1', headers: H })
check('library panel page is not prefilled', plainUi.status === 200 && !/<meta name="doclib-boot" content=/.test(plainUi.text) && /<meta name="doclib-token"/.test(plainUi.text))
check('prefilled doc reflects the saved theme', await (async () => {
  await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { theme: 'crimson' } })
  const r = await call({ url: '/doclib/ui?doc=' + encodeURIComponent(doc.id), headers: H })
  const m = /<meta name="doclib-boot" content="([A-Za-z0-9+/=]+)">/.exec(r.text)
  const j = m ? JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')) : {}
  await call({ method: 'POST', url: '/doclib/api/meta', headers: A, body: { theme: 'ink' } })
  return j.theme === 'crimson'
})())
const docApi = await call({ url: '/doclib/api/doc?id=' + encodeURIComponent(doc.id), headers: { ...HOST, 'x-doclib-token': token } })
const docApiJ = JSON.parse(docApi.text)
check('single-doc editor endpoint returns just that doc + theme/meta', docApi.status === 200 && docApiJ.ok === true && docApiJ.doc.id === doc.id && docApiJ.theme === 'ink' && !('docs' in docApiJ), docApi.text.slice(0, 160))
const docApiMissing = await call({ url: '/doclib/api/doc?id=nope', headers: { ...HOST, 'x-doclib-token': token } })
check('single-doc endpoint 404 for unknown doc', docApiMissing.status === 404, docApiMissing.status)
const docApiNoId = await call({ url: '/doclib/api/doc', headers: { ...HOST, 'x-doclib-token': token } })
check('single-doc endpoint requires id', docApiNoId.status === 400, docApiNoId.status)
const docApiNoTok = await call({ url: '/doclib/api/doc?id=' + encodeURIComponent(doc.id), headers: H })
check('single-doc endpoint requires token', docApiNoTok.status === 401, docApiNoTok.status)
const owMod = await import(pathToFileURL(path.join(PLUGIN, 'lib/openwindow.js')).href)
const appArgs = owMod.appWindowArgs('http://127.0.0.1:1/doclib/ui?doc=x', 'C:/tmp/prof')
check('app window uses --app= mode + dedicated profile (not a browser tab)', appArgs.includes('--app=http://127.0.0.1:1/doclib/ui?doc=x') && appArgs.includes('--user-data-dir=C:/tmp/prof') && appArgs.includes('--no-first-run') && !appArgs.includes('--new-window'), appArgs)
check('app profile dir is isolated under dsh-doclib', /dsh-doclib[\\/]app-window$/.test(owMod.appProfileDir()), owMod.appProfileDir())
check('open-window reports app mode when skipped is false / skipped in tests', owJ.mode === '' && owJ.skipped === true, ow.text.slice(0, 220))

/* ---- 10. AI: polish / streaming / cancellation ---- */
aiQueue.push(JSON.stringify(['春风拂面。', '第二段润色。']))
const pol = await call({ method: 'POST', url: '/doclib/api/ai/polish', headers: A, body: { blocks: ['春风来了。', '第二段。'] } })
const polJ = JSON.parse(pol.text)
check('ai polish returns per-paragraph results', polJ.ok === true && Array.isArray(polJ.results) && polJ.results.length === 2 && polJ.results[0] === '春风拂面。', pol.text.slice(0, 200))
aiQueue.push('```json\n["甲改","乙改"]\n```')
const pol2 = await call({ method: 'POST', url: '/doclib/api/ai/polish', headers: A, body: { blocks: ['甲', '乙'] } })
check('ai polish tolerates fenced JSON', JSON.parse(pol2.text).ok === true && JSON.parse(pol2.text).results[1] === '乙改', pol2.text.slice(0, 200))
aiQueue.push('["只有一段"]')
const polBad = await call({ method: 'POST', url: '/doclib/api/ai/polish', headers: A, body: { blocks: ['甲', '乙'] } })
const polBadJ = JSON.parse(polBad.text)
check('ai polish rejects mismatched length', polBadJ.ok === false && /不一致/.test(polBadJ.error), polBadJ)
const polEmpty = await call({ method: 'POST', url: '/doclib/api/ai/polish', headers: A, body: { blocks: [] } })
check('ai polish rejects empty input', JSON.parse(polEmpty.text).ok === false)

/* ---- 10b. AI proofread (typo check) ---- */
const proofBlocks = ['我们今天在坐在这里开会。', '他以经到了。']
aiQueue.push('```json\n[\n' +
  '{"block":0,"wrong":"在坐","right":"在座","reason":"同音字误用"},\n' +
  '{"block":0,"wrong":"不存在的词","right":"x","reason":"瞎编"},\n' +
  '{"block":9,"wrong":"开会","right":"开会吧","reason":"越界"},\n' +
  '{"block":1,"wrong":"以经","right":"以经","reason":"没改"},\n' +
  '{"block":1,"wrong":"以经","right":"已经","reason":"同音字误用"},\n' +
  '{"block":0,"wrong":"今天","right":"今日","reason":"这是一个超过二十四个字的说明用来测试服务端截断行为是否正确"}\n' +
  ']\n```')
const proof1 = await call({ method: 'POST', url: '/doclib/api/ai/proofread', headers: A, body: { blocks: proofBlocks } })
const proof1J = JSON.parse(proof1.text)
const pf = proof1J.findings || []
check('ai proofread returns validated findings', proof1J.ok === true && Array.isArray(pf) && pf.length === 3, proof1.text.slice(0, 300))
check('ai proofread drops invented / out-of-range / unchanged items', !pf.some(f => f.wrong === '不存在的词' || f.wrong === '越界' || (f.wrong === '以经' && f.right === '以经')), pf)
check('ai proofread keeps quoted fixes with ids and reasons', pf[0] && pf[0].id === 1 && pf[0].block === 0 && pf[0].wrong === '在坐' && pf[0].right === '在座' && pf[0].reason === '同音字误用' && pf[1] && pf[1].block === 1 && pf[1].wrong === '以经' && pf[1].right === '已经', pf)
check('ai proofread trims over-long reasons', pf[2] && pf[2].wrong === '今天' && pf[2].right === '今日' && pf[2].reason.length > 0 && pf[2].reason.length <= 24, pf[2])
aiQueue.push('[]')
const proofEmpty = await call({ method: 'POST', url: '/doclib/api/ai/proofread', headers: A, body: { blocks: ['没有错字。'] } })
check('ai proofread accepts empty array result', JSON.parse(proofEmpty.text).ok === true && JSON.parse(proofEmpty.text).findings.length === 0, proofEmpty.text.slice(0, 160))
aiQueue.push('我觉得这里没有错别字')
const proofBad = await call({ method: 'POST', url: '/doclib/api/ai/proofread', headers: A, body: { blocks: ['测试。'] } })
const proofBadJ = JSON.parse(proofBad.text)
check('ai proofread rejects unparsable reply', proofBadJ.ok === false && /无法解析/.test(proofBadJ.error || ''), proofBadJ)
const proofNoBlocks = await call({ method: 'POST', url: '/doclib/api/ai/proofread', headers: A, body: { blocks: [] } })
check('ai proofread rejects empty input', JSON.parse(proofNoBlocks.text).ok === false, proofNoBlocks.text.slice(0, 160))
const capTokens = Array.from({ length: 70 }, (_, i) => '词' + String.fromCharCode(0x4e00 + i))
aiQueue.push(JSON.stringify(capTokens.map((w, i) => ({ block: 0, wrong: w, right: '改' + i, reason: '测试' }))))
const proofCap = await call({ method: 'POST', url: '/doclib/api/ai/proofread', headers: A, body: { blocks: [capTokens.join('，') + '。'] } })
const capJ = JSON.parse(proofCap.text)
check('ai proofread caps the number of findings at 60', capJ.ok === true && capJ.findings.length === 60 && capJ.findings[59].wrong === capTokens[59], capJ.findings && capJ.findings.length)

aiQueue.push('雨还在下，檐下的水声一阵紧似一阵。')
const streamed = await call({ method: 'POST', url: '/doclib/api/ai/stream', headers: A, body: { action: 'continue', prev: '天暗下来了。', text: '我没有开灯。' } })
const evs = streamed.text.split('\n\n').map(b => b.trim()).filter(Boolean).map(b => { try { return JSON.parse(b.replace(/^data:\s*/, '')) } catch { return null } }).filter(Boolean)
check('ai stream responds as SSE', streamed.status === 200 && /text\/event-stream/.test(streamed.headers['content-type'] || ''), { status: streamed.status, ct: streamed.headers['content-type'] })
check('ai stream emits start, delta*, done', evs[0] && evs[0].type === 'start' && evs.some(e => e.type === 'delta') && evs[evs.length - 1].type === 'done' && evs[evs.length - 1].result === '雨还在下，檐下的水声一阵紧似一阵。', evs.map(e => e.type))
check('ai stream deltas concatenate to result', evs.filter(e => e.type === 'delta').map(e => e.text).join('') === evs[evs.length - 1].result)

let aborted = false
aiQueue.push(async function* (options) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: '慢' }
  await new Promise((_, rej) => {
    const on = () => { aborted = true; rej(new Error('aborted')) }
    if (options.signal.aborted) on(); else options.signal.addEventListener('abort', on, { once: true })
  })
})
const cut = await call({ method: 'POST', url: '/doclib/api/ai/stream', headers: A, body: { action: 'continue', text: '测试' }, abortAfter: 120 })
check('closing the stream aborts the model call', aborted === true && cut.ended === false && !cut.text.includes('"type":"error"'), { aborted, ended: cut.ended, tail: cut.text.slice(-80) })
aiQueue.length = 0

/* ---- 11. disposers ---- */
for (const { d } of disposers) { if (typeof d === 'function') d() }
check('route disposed', routeDisposed)
check('tool disposed', toolDisposed)
check('3 effects registered', disposers.length === 3, disposers.map(x => x.label))

await new Promise(r => setTimeout(r, 200))
await fsp.rm(TMP, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nALL HOST TESTS PASSED')
process.exit(failed ? 1 : 0)
