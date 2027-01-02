// Build ui/app.html from src/app.html, wiring the prototype UI to the real host API.
// Usage: node scripts/build-ui.mjs   (also runs automatically before `npm pack` via prepack)
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src', 'app.html')
const OUT = path.join(ROOT, 'ui', 'app.html')

let s = fs.readFileSync(SRC, 'utf8')
const misses = []
function rep(a, b) {
  if (!s.includes(a)) { misses.push('MISS: ' + a.slice(0, 70).replace(/\n/g, '\\n')); return }
  s = s.split(a).join(b)
}
function cut(startMarker, endMarker, newText, includeEnd = false) {
  const i = s.indexOf(startMarker)
  if (i < 0) { misses.push('CUT START MISS: ' + startMarker.slice(0, 50)); return }
  const j = s.indexOf(endMarker, i + startMarker.length)
  if (j < 0) { misses.push('CUT END MISS: ' + endMarker.slice(0, 50)); return }
  s = s.slice(0, i) + newText + s.slice(includeEnd ? j : j + endMarker.length)
}

/* ---------------- 1. layout: drop the fake rail, add close buttons ---------------- */
cut('  <!-- dark rail -->', '  <div class="stage">', '', true)

cut('          <button class="btn soft" id="simAiBtn"', '          <button class="btn ghost" id="themeBtn"', '', true)
// close button in library header (after 新建文档)
rep(
`            新建文档
          </button>
        </div>
      </header>`,
`            新建文档
          </button>
          <button class="btn ghost" id="closeLibBtn" title="收起文档库，回到 DeepSeek Harness">✕ 返回会话</button>
        </div>
      </header>`)
// close button in editor topbar
rep(
`            导出 Word
          </button>
        </div>
      </header>`,
`            导出 Word
          </button>
          <button class="top-btn" id="closeEdBtn" title="收起文档库，回到 DeepSeek Harness">✕ 收起</button>
        </div>
      </header>`)

rep('accept=".doc,.docx,.wps,.txt,.md,.markdown,.rtf"', 'accept=".docx,.doc,.txt,.md,.markdown,.html,.htm"')

/* ---------------- 2. copy tweaks ---------------- */
rep('原型演示：选中文字后右键「AI 修改」，在弹出的框里写需求即可改稿', '选中文字后右键「AI 修改」，在弹出的框里写需求即可改稿；段末按空格可 AI 续写')
rep('原型演示：分隔线、引用、日期可用；图片与表格为占位功能', '分隔线、引用、日期、图片、表格均可在正文中插入')
rep('AI 生成的 Word 自动归档 · 手动添加 · 分组与标签管理', 'AI 生成自动归档 · 手动添加 · 分组与标签管理')
rep('AI 全文润色将在正式版接入，先试试选中文字右键「AI 修改」', 'AI 全文润色会逐段润色正文文字，保留标题、列表、表格与图片结构')
rep('删除后无法恢复（原型演示）。', '删除后无法恢复。')

/* ---------------- 3. help panel ---------------- */
{
  const i = s.indexOf('<h4>演示指引</h4>')
  const j = s.indexOf('<input type="file"', i)
  if (i < 0 || j < 0) misses.push('MISS: help panel')
  else {
    const help = `<h4>使用说明</h4>
  <div class="help-sub">文档库就在 DeepSeek Harness 里，右上角「返回会话」随时收起</div>
  <ol class="help-list">
    <li><span class="help-num">1</span><div><b>文档库</b>：左侧按<b>分组</b>与<b>标签</b>筛选，也可以直接搜索；右上角「新建文档」写新文章，「导入文档」把本地 <b>.docx / .md</b> 文档收进来；右上角「主题」可在墨黑、靛蓝、松绿、朱砂、梅紫、琥珀六套配色间切换；点开文档会在<b>独立窗口</b>（无标签栏、无地址栏）里编辑；卡片右上角「⋯」可以重命名、移动分组、管理标签、导出 Word / Markdown、删除。</div></li>
    <li><span class="help-num">2</span><div><b>AI 自动归档</b>：在会话里让 AI 写文档并<b>存入文档库</b>，它会直接出现在这里（标「AI 生成」）；AI 在工作区里写出的 Word（.docx）文档也会自动收进来（标「AI 生成 · 自动归档」）。</div></li>
    <li><span class="help-num">3</span><div><b>AI 修改</b>：打开文档，选中文字点<b>右键</b>，菜单最下面是「AI 修改」→ 在弹出的框里写要求（比如「更克制一点」），AI 直接把选中的文字改好；不选文字直接右键，就改光标所在的整段。</div></li>
    <li><span class="help-num">4</span><div><b>空格续写</b>：把光标放到某段末尾（或空行）按<b>空格</b>，会出现灰色的 AI 续写建议；<b>Tab</b> 采纳、<b>Esc</b> 忽略，下方浮条里还能写续写方向，或点「换个说法」重新生成。</div></li>
    <li><span class="help-num">5</span><div><b>AI 查错别字</b>：打开文档切到<b>审阅</b>页签，点「AI 查错别字」，AI 会逐段找出错别字、漏字多字和明显的标点错误，在正文里用红色波浪线标出来；在弹出的小面板里可以逐条「改正」或「全部改正」，改错了点提示里的「撤销」或按 Ctrl+Z 就能恢复。</div></li>
  </ol>
  <p class="help-note">文档保存在本机 ~/.dsh/doclib/library.json，编辑后自动保存，界面主题也记在这里；AI 修改、续写、润色与查错别字使用的是你在 Harness 里当前选择的默认模型。</p>
</div>

`
    s = s.slice(0, i) + help + s.slice(j)
  }
}
rep('  演示指引\n</button>', '  使用说明\n</button>')

/* ---------------- 4. extra CSS ---------------- */
{
  const k = s.indexOf('</style>')
  if (k < 0) misses.push('MISS: </style>')
  else {
    s = s.slice(0, k) + `.lib-actions .btn.ghost{background:#fff;color:#444A54;border:1px solid var(--line)}
.lib-actions .btn.ghost:hover{background:#F6F7F8;color:#17191E;border-color:#C9CCD3}
.save-state.error{color:#C9363B}
.paper table{width:100%;border-collapse:collapse;margin:12px 0 14px;font-size:.94em;line-height:1.7;table-layout:auto}
.paper th,.paper td{border:1px solid #DDDEE2;padding:6px 10px;text-align:left;vertical-align:top;min-width:36px}
.paper th{background:#F6F6F7;font-weight:600}
.paper td p,.paper th p,.paper td,.paper th{text-indent:0}
.paper img{max-width:100%;height:auto;display:inline-block;margin:4px 0;border-radius:2px;vertical-align:middle}
.modal-row{display:flex;align-items:center;gap:10px;margin-top:10px}
.modal-row label{width:52px;font-size:13px;color:#4B5563;flex:none}
.modal-row .modal-input{margin-top:0}
` + s.slice(k)
  }
}

/* ---------------- 5. backend bridge helpers ---------------- */
rep('/* ================= data ================= */',
`/* ================= backend bridge ================= */
const DOCLIB_API = '/doclib/api';
const DOCLIB_TOKEN = (document.querySelector('meta[name="doclib-token"]') || {}).content || '';
async function api(pathname, opts){
  opts = opts || {};
  const init = { method: opts.method || 'GET', headers: { 'X-Doclib-Token': DOCLIB_TOKEN } };
  if (opts.body != null) { init.headers['Content-Type'] = 'application/json'; init.body = opts.body; }
  let r;
  try { r = await fetch(DOCLIB_API + pathname, init); } catch (e) { throw new Error('连不上文档库后端（' + (e && e.message || e) + '）'); }
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('请求失败 HTTP ' + r.status));
  return j;
}
const saveTimers = new Map();
function queueDocSave(doc, delay){
  if (!doc || !doc.id) return;
  clearTimeout(saveTimers.get(doc.id));
  saveTimers.set(doc.id, setTimeout(() => { saveDocNow(doc); }, delay == null ? 500 : delay));
}
async function saveDocNow(doc){
  if (!doc || !doc.id) return;
  clearTimeout(saveTimers.get(doc.id));
  try {
    await api('/docs/' + encodeURIComponent(doc.id), { method: 'PUT', body: JSON.stringify({ title: doc.title, content: doc.content, group: doc.group, tags: doc.tags, indent: doc.indent, lh: doc.lh, margin: doc.margin, session: doc.session }) });
  } catch (e) {
    if (state.currentDocId === doc.id) setSaveIndicator('error');
    toast('保存失败：' + e.message, { duration: 3600 });
  }
}
let metaTimer = null;
function saveMeta(){
  clearTimeout(metaTimer);
  metaTimer = setTimeout(() => {
    api('/meta', { method: 'POST', body: JSON.stringify({ groups: state.groups, tags: state.tags, groupColors: state.groupColors }) }).catch(e => toast('保存分组/标签失败：' + e.message, { duration: 3000 }));
  }, 400);
}
async function closeEmbed(){
  // 先把还没落盘的编辑立刻存掉，再收起文档库
  try { const d = currentDoc(); if (d && d.id && saveTimers.has(d.id)) await saveDocNow(d); } catch (e) {}
  try {
    if (window.parent && window.parent !== window) {
      const target = (location.origin && location.origin !== 'null') ? location.origin : '*';
      window.parent.postMessage({ type: 'doclib:close' }, target);
    }
  } catch (e) {}
}
window.addEventListener('pagehide', () => {
  try {
    const d = currentDoc(); if (!d || !d.id || !saveTimers.has(d.id)) return;
    clearTimeout(saveTimers.get(d.id));
    fetch(DOCLIB_API + '/docs/' + encodeURIComponent(d.id), { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Doclib-Token': DOCLIB_TOKEN }, body: JSON.stringify({ title: d.title, content: d.content, group: d.group, tags: d.tags, indent: d.indent, lh: d.lh, margin: d.margin, session: d.session }) }).catch(() => {});
  } catch (e) {}
});
/* 白名单清洗：只保留编辑器用到的标签/属性/样式，其余一律去掉（编辑区与导入内容共用） */
const SANITIZE_TAGS = { H1:1,H2:1,H3:1,H4:1,H5:1,H6:1,P:1,DIV:1,SPAN:1,BR:1,HR:1,BLOCKQUOTE:1,UL:1,OL:1,LI:1,B:1,STRONG:1,I:1,EM:1,U:1,S:1,STRIKE:1,DEL:1,INS:1,SUB:1,SUP:1,CODE:1,PRE:1,A:1,IMG:1,TABLE:1,THEAD:1,TBODY:1,TFOOT:1,TR:1,TH:1,TD:1 };
const SANITIZE_DROP = { SCRIPT:1,STYLE:1,IFRAME:1,OBJECT:1,EMBED:1,APPLET:1,SVG:1,MATH:1,TEMPLATE:1,NOSCRIPT:1,LINK:1,META:1,BASE:1,FORM:1,INPUT:1,TEXTAREA:1,SELECT:1,OPTION:1,BUTTON:1,TITLE:1,FRAMESET:1,FRAME:1,AUDIO:1,VIDEO:1,SOURCE:1,CANVAS:1,MAP:1,AREA:1,PICTURE:1 };
const SANITIZE_STYLE_PROPS = ['font-family','font-size','color','background-color','text-align','text-decoration','text-decoration-line','font-weight','font-style','line-height','text-indent','margin-left','margin-right','letter-spacing','vertical-align','border','border-top','border-right','border-bottom','border-left','border-width','border-style','border-color','border-collapse','border-spacing','padding','padding-top','padding-right','padding-bottom','padding-left','width','height','min-width','max-width','min-height','max-height','table-layout','overflow-wrap','word-break','white-space'];
const SANITIZE_IMAGE_MAX_CHARS = 3000000;
function sanitizeStyle(s){
  const out = [];
  String(s || '').split(';').forEach(decl => {
    const i = decl.indexOf(':'); if (i < 0) return;
    const prop = decl.slice(0, i).trim().toLowerCase(); const val = decl.slice(i + 1).trim();
    if (SANITIZE_STYLE_PROPS.indexOf(prop) < 0 || !val || val.length > 200) return;
    if (/url\\s*\\(|expression\\s*\\(|javascript:|@import|behavior\\s*:|-moz-binding|[<>\\\\]|\\/\\*/i.test(val)) return;
    out.push(prop + ':' + val);
  });
  return out.join(';');
}
function safeDocUrl(raw){
  try {
    const u = new URL(String(raw || '').trim(), location.href);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') return u.href;
  } catch (e) {}
  return null;
}
function safeDocImage(raw){
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > SANITIZE_IMAGE_MAX_CHARS) return '';
  return /^data:image\\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=\\s]+$/i.test(s) ? s : '';
}
function sanitizeDocHtml(html){
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html == null ? '' : html);
  function walk(node){
    Array.from(node.childNodes).forEach(n => {
      if (n.nodeType === 8) { n.remove(); return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (SANITIZE_DROP[tag]) { n.remove(); return; }
      if (!SANITIZE_TAGS[tag]) {
        walk(n);
        const frag = document.createDocumentFragment();
        while (n.firstChild) frag.appendChild(n.firstChild);
        n.replaceWith(frag);
        return;
      }
      let safeHref = null, safeSrc = '';
      Array.from(n.attributes).forEach(a => {
        const name = a.name.toLowerCase();
        if (name === 'class') {
          const kept = String(a.value).split(/\\s+/).filter(c => c === 'doc-meta' || ((tag === 'CODE' || tag === 'PRE') && /^language-[a-z0-9+#._-]{1,24}$/i.test(c)));
          if (kept.length) n.setAttribute('class', kept.join(' ')); else n.removeAttribute('class');
        } else if (name === 'style') {
          const st = sanitizeStyle(a.value);
          if (st) n.setAttribute('style', st); else n.removeAttribute('style');
        } else if (tag === 'A' && name === 'href') {
          safeHref = safeDocUrl(a.value);
        } else if (tag === 'A' && (name === 'target' || name === 'rel')) {
          // 下面统一重写
        } else if (tag === 'IMG' && name === 'src') {
          safeSrc = safeDocImage(a.value);
        } else if (tag === 'IMG' && (name === 'alt' || name === 'width' || name === 'height')) {
          // 下面统一重写
        } else if ((tag === 'TD' || tag === 'TH') && name === 'colspan') {
          // 下面统一重写
        } else n.removeAttribute(a.name);
      });
      if (tag === 'A') {
        if (safeHref) { n.setAttribute('href', safeHref); n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer nofollow'); }
        else { n.removeAttribute('href'); n.removeAttribute('target'); n.removeAttribute('rel'); }
      }
      if (tag === 'IMG') {
        if (!safeSrc) { n.remove(); return; }
        n.setAttribute('src', safeSrc);
        const alt = String(n.getAttribute('alt') || '').slice(0, 200);
        if (alt) n.setAttribute('alt', alt); else n.removeAttribute('alt');
        ['width', 'height'].forEach(dim => {
          const v = parseInt(n.getAttribute(dim) || '', 10);
          if (Number.isFinite(v) && v > 0) n.setAttribute(dim, String(Math.min(4096, v))); else n.removeAttribute(dim);
        });
      }
      if (tag === 'TD' || tag === 'TH') {
        const cs = parseInt(n.getAttribute('colspan') || '', 10);
        if (Number.isFinite(cs) && cs > 1) n.setAttribute('colspan', String(Math.min(20, cs))); else n.removeAttribute('colspan');
      }
      walk(n);
    });
  }
  walk(tpl.content);
  return tpl.innerHTML;
}

/* ================= data ================= */`)

rep(`function requestEditDoc(id, opts){
  openEditor(id, opts);
}`, `function requestEditDoc(id, opts){
  opts = opts || {};
  if (new URLSearchParams(location.search).get('doc')) { openEditor(id, opts); return; }
  function directOpen(){
    let win = null;
    try {
      const w = 1280, h = 880;
      const left = Math.max(0, Math.round(((screen.availWidth || w) - w) / 2));
      const top = Math.max(0, Math.round(((screen.availHeight || h) - h - 40) / 2));
      const url = '/doclib/ui?doc=' + encodeURIComponent(id) + (opts.newDoc ? '&new=1' : '');
      win = window.open(url, 'doclib-editor-' + id, 'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top);
    } catch (e) { win = null; }
    if (win && !win.closed) { try { win.focus(); } catch (e) {} return; }
    openEditor(id, opts);
  }
  api('/open-window', { method: 'POST', body: JSON.stringify({ docId: id, newDoc: !!opts.newDoc }) }).then(j => {
    if (j && j.launched) {
      const doc = getDoc(id);
      toast('已在新窗口打开《' + ((doc && doc.title) || '文档') + '》', { duration: 2400 });
      return;
    }
    directOpen();
  }).catch(directOpen);
}`)

rep('state.docs = seedDocs();', 'state.docs = [];')

/* ---------------- 5b. streaming AI helper (SSE over fetch) ---------------- */
rep('const saveTimers = new Map();', `const saveTimers = new Map();
async function streamAi(payload, onDelta, signal){
  let r;
  try {
    r = await fetch(DOCLIB_API + '/ai/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Doclib-Token': DOCLIB_TOKEN }, body: JSON.stringify(payload), signal: signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('已取消');
    throw new Error('连不上文档库后端（' + (e && e.message || e) + '）');
  }
  if (!r.ok || !r.body) {
    let msg = '请求失败 HTTP ' + r.status;
    try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (e) {}
    throw new Error(msg);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '', finalEv = null, failErr = null;
  const consume = block => {
    const data = block.split('\\n').filter(l => l.indexOf('data:') === 0).map(l => l.slice(5).trim()).join('\\n');
    if (!data) return;
    let ev; try { ev = JSON.parse(data); } catch (e) { return; }
    if (ev.type === 'delta' && typeof ev.text === 'string') { try { onDelta(ev.text); } catch (e) {} }
    else if (ev.type === 'done') finalEv = ev;
    else if (ev.type === 'error') failErr = new Error(ev.error || 'AI 请求失败');
  };
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      buf += dec.decode(part.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\\n\\n')) >= 0) { const block = buf.slice(0, idx); buf = buf.slice(idx + 2); consume(block); }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('已取消');
    throw e;
  }
  buf += dec.decode();
  if (buf.trim()) consume(buf);
  if (failErr) throw failErr;
  if (!finalEv || typeof finalEv.result !== 'string') throw new Error('AI 没有返回内容');
  return finalEv.result;
}`)

/* ---------------- 6. library persistence hooks ---------------- */
rep(`      doc.content = d.innerHTML; doc.updatedAt = Date.now();
      renderLibrary(); toast('已重命名为《' + v + '》', { duration: 2200 });`,
`      doc.content = d.innerHTML; doc.updatedAt = Date.now();
      saveDocNow(doc);
      renderLibrary(); toast('已重命名为《' + v + '》', { duration: 2200 });`)

rep(`      state.docs = state.docs.filter(d => d.id !== docId);
      if (state.currentDocId === docId) { state.currentDocId = null; state.view = 'library'; viewEd.classList.add('hidden'); viewLib.classList.remove('hidden'); }
      renderLibrary(); toast('已删除《' + doc.title + '》', { duration: 2400 });`,
`      state.docs = state.docs.filter(d => d.id !== docId);
      if (state.currentDocId === docId) { state.currentDocId = null; state.view = 'library'; viewEd.classList.add('hidden'); viewLib.classList.remove('hidden'); }
      api('/docs/' + encodeURIComponent(docId), { method: 'DELETE' }).catch(err => toast('删除失败：' + err.message, { duration: 3200 }));
      renderLibrary(); toast('已删除《' + doc.title + '》', { duration: 2400 });`)

rep(`    doc.group = g; doc.updatedAt = Date.now();
    closePopover(); renderLibrary();`,
`    doc.group = g; doc.updatedAt = Date.now();
    saveDocNow(doc);
    if (g && !state.groups.includes(g)) { state.groups.push(g); saveMeta(); }
    closePopover(); renderLibrary();`)

rep(`    if (doc.tags.includes(t)) doc.tags = doc.tags.filter(x => x !== t); else doc.tags.push(t);
    doc.updatedAt = Date.now();
    renderLibrary(); openTagManager(docId, rect);`,
`    if (doc.tags.includes(t)) doc.tags = doc.tags.filter(x => x !== t); else doc.tags.push(t);
    doc.updatedAt = Date.now();
    saveDocNow(doc);
    renderLibrary(); openTagManager(docId, rect);`)

rep(`    if (!getAllTags().includes(t) && !state.tags.includes(t)) state.tags.push(t);
    if (!doc.tags.includes(t)) doc.tags.push(t);
    doc.updatedAt = Date.now();
    renderLibrary(); openTagManager(docId, rect);`,
`    if (!getAllTags().includes(t) && !state.tags.includes(t)) state.tags.push(t);
    if (!doc.tags.includes(t)) doc.tags.push(t);
    doc.updatedAt = Date.now();
    saveDocNow(doc); saveMeta();
    renderLibrary(); openTagManager(docId, rect);`)

rep(`  if (rm) { doc.tags = doc.tags.filter(t => t !== rm.dataset.rmtag); doc.updatedAt = Date.now(); renderProps(); setSaveIndicator('saved'); return; }`,
`  if (rm) { doc.tags = doc.tags.filter(t => t !== rm.dataset.rmtag); doc.updatedAt = Date.now(); queueDocSave(doc, 0); renderProps(); setSaveIndicator('saved'); return; }`)

rep(`      state.groups.push(v); state.groupColors[v] = GROUP_PALETTE[(state.groups.length - 1) % GROUP_PALETTE.length];
        state.filterGroup = v; renderLibrary();`, `      state.groups.push(v); state.groupColors[v] = GROUP_PALETTE[(state.groups.length - 1) % GROUP_PALETTE.length];
        saveMeta();
        state.filterGroup = v; renderLibrary();`)

/* ---------------- 7. import / create document ---------------- */
{
  const a = `$('#fileInput').addEventListener('change', e => {`
  const b = `function simulateAiDoc(){`
  const i = s.indexOf(a), j = s.indexOf(b, i)
  if (i < 0 || j < 0) misses.push('MISS: fileInput block')
  else {
    s = s.slice(0, i) + `$('#fileInput').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0]; e.target.value = '';
  if (!f) return;
  let title = (f.name.replace(/\\.[^.]+$/, '') || '导入的文档').slice(0, 60);
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  try {
    let content = '';
    if (ext === 'docx' || ext === 'md' || ext === 'markdown') {
      toast(ext === 'docx' ? '正在解析 Word 文档…' : '正在解析 Markdown 文档…', { duration: 1800 });
      const b64 = await fileToBase64(f);
      const j = await api('/import', { method: 'POST', body: JSON.stringify({ filename: f.name, dataBase64: b64 }) });
      content = j.content;
      if (j.title) title = String(j.title).slice(0, 80);
    } else if (ext === 'doc') {
      toast('旧版 .doc 暂不能解析，请在 Word/WPS 里另存为 .docx 后再添加', { duration: 3800 }); return;
    } else if (ext === 'html' || ext === 'htm') {
      content = sanitizeDocHtml(await f.text());
      if (!/<h1[\\s>]/i.test(content)) content = '<h1>' + esc(title) + '</h1>' + content;
    } else {
      const text = await f.text();
      content = '<h1>' + esc(title) + '</h1><p class="doc-meta">导入自 ' + esc(f.name) + '</p>' + text.split(/\\r?\\n\\s*\\r?\\n/).filter(x => x.trim()).map(p => '<p>' + esc(p).replace(/\\n/g, '<br>') + '</p>').join('');
    }
    if (!/<p[\\s>]/i.test(content)) content += '<p><br></p>';
    const group = (state.filterGroup && state.filterGroup !== 'all') ? state.filterGroup : '';
    const j2 = await api('/docs', { method: 'POST', body: JSON.stringify({ title: title, content: content, group: group, tags: ['待整理'], source: 'import' }) });
    state.docs.unshift(j2.doc);
    requestEditDoc(j2.doc.id);
    toast('已把《' + title + '》添加到文档库', { duration: 2600 });
  } catch (err) { toast('导入失败：' + err.message, { duration: 3800 }); }
});
function fileToBase64(f){ return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('读取文件失败')); r.readAsDataURL(f); }); }
` + s.slice(j)
  }
}
/* $('#simAiBtn') listener was removed together with the file-input block above. */

{
  const a = `function createDoc(){`
  const b = `/* ================= editor ================= */`
  const i = s.indexOf(a), j = s.indexOf(b, i)
  if (i < 0 || j < 0) misses.push('MISS: createDoc block')
  else {
    s = s.slice(0, i) + `async function createDoc(){
  try {
    const group = (state.filterGroup !== 'all' && state.filterGroup !== '') ? state.filterGroup : '';
    const content = '<h1>未命名文档</h1><p class="doc-meta">梦安 · ' + todayStr() + '</p><p><br></p>';
    const j = await api('/docs', { method: 'POST', body: JSON.stringify({ title: '未命名文档', content: content, group: group, tags: [], source: 'manual' }) });
    state.docs.unshift(j.doc);
    if (group && !state.groups.includes(group)) { state.groups.push(group); saveMeta(); }
    requestEditDoc(j.doc.id, { newDoc: true });
  } catch (err) { toast('新建文档失败：' + err.message, { duration: 3600 }); }
}

` + s.slice(j)
  }
}

/* ---------------- 8. save indicator / syncDoc ---------------- */
rep(`  doc.margin = paper.dataset.margin || 'normal';
}`, `  doc.margin = paper.dataset.margin || 'normal';
  if (document.body.classList.contains('standalone')) document.title = (doc.title || '未命名文档') + ' · 文档库';
  queueDocSave(doc, 80);
}`)
rep(`  $('#crumbTitle').textContent = t || '未命名文档';`, `  $('#crumbTitle').textContent = t || '未命名文档';
  if (document.body.classList.contains('standalone')) document.title = (t || '未命名文档') + ' · 文档库';`)
rep(`  $('#crumbTitle').textContent = doc.title || '未命名文档';`, `  $('#crumbTitle').textContent = doc.title || '未命名文档';
  if (document.body.classList.contains('standalone')) document.title = (doc.title || '未命名文档') + ' · 文档库';`)
rep(`  if (mode === 'saving') { el.className = 'save-state saving'; el.innerHTML = '<span class="save-dot"></span>正在保存…'; }
  else {`, `  if (mode === 'saving') { el.className = 'save-state saving'; el.innerHTML = '<span class="save-dot"></span>正在保存…'; }
  else if (mode === 'error') { el.className = 'save-state error'; el.innerHTML = '保存失败，改动只在本地，请稍后重试'; }
  else {`)

rep(`  if (!doc.tags.includes(t)) { doc.tags.push(t); doc.updatedAt = Date.now(); }
  renderProps();
  return true;`, `  if (!doc.tags.includes(t)) { doc.tags.push(t); doc.updatedAt = Date.now(); }
  queueDocSave(doc, 0);
  renderProps();
  return true;`)

/* ---------------- 9. real AI edit ---------------- */
{
  const a = `  setTimeout(() => {\n    if (!aiPop || aiPop !== ctx) return;\n    const doc = currentDoc();`
  const i = s.indexOf(a)
  if (i < 0) misses.push('MISS: submitAiEdit block')
  else {
    const endMarker = `}, 880);`
    const j = s.indexOf(endMarker, i)
    if (j < 0) misses.push('MISS: submitAiEdit end')
    else {
      const newBlock = `  const payload = ctx.text.trim()
    ? { text: ctx.text, instruction: ctx.instruction, scope: ctx.scope }
    : { instruction: ctx.instruction, before: beforeTextFor(ctx) };
  const endpoint = ctx.text.trim() ? '/ai/edit' : '/ai/write';
  api(endpoint, { method: 'POST', body: JSON.stringify(payload) }).then(j => {
    if (aiPop !== ctx) return;
    const result = String(j.result || '').trim();
    if (!result || result === ctx.text.trim()) {
      aiPopover.classList.remove('loading');
      const ov = $('.ap-loading', aiPopover); if (ov) ov.remove();
      aiPop = null; closeAiPopover();
      toast('AI 没有给出改动，换一个更具体的说法试试', { icon: 'spark', duration: 3000 });
      return;
    }
    applyAiEdit(ctx, result);
  }).catch(err => {
    if (aiPop !== ctx) return;
    aiPopover.classList.remove('loading');
    const ov = $('.ap-loading', aiPopover); if (ov) ov.remove();
    toast('AI 修改失败：' + err.message, { icon: 'spark', duration: 4500 });
  });
`
      s = s.slice(0, i) + newBlock + s.slice(j + endMarker.length)
    }
  }
}
// helper beforeTextFor + real continuation: replace requestGhost
rep('function showAiEdit(ctx){', `function beforeTextFor(ctx){
  const blk = ctx.range && closestBlock(ctx.range.startContainer);
  const ps = $$('p:not(.doc-meta)', paper);
  const i = ps.indexOf(blk);
  return (i < 0 ? ps : ps.slice(Math.max(0, i - 2), i)).map(p => p.innerText.trim()).filter(Boolean).join('\\n');
}
function showAiEdit(ctx){`)

{
  const a = `function requestGhost(){`
  const b = `function regenGhost(){`
  const i = s.indexOf(a), j = s.indexOf(b, i)
  if (i < 0 || j < 0) misses.push('MISS: requestGhost block')
  else {
    s = s.slice(0, i) + `let ghostAbort = null;
function stopGhostRequest(){
  if (ghostAbort) { const ac = ghostAbort; ghostAbort = null; try { ac.abort(); } catch (e) {} }
}
function requestGhost(){
  if (!ghost) return;
  const g = ghost;
  g.full = ''; g.ready = false;
  if (g.typing) { clearInterval(g.typing); g.typing = null; }
  g.span.textContent = '';
  setGhostBarLoading(true);
  stopGhostRequest();
  const ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  ghostAbort = ac;
  const blocks = $$('p:not(.doc-meta)', paper);
  const idx = blocks.indexOf(g.block);
  const text = g.block.textContent.replace(/\\u200b/g, '');
  const prev = blocks.slice(Math.max(0, idx - 2), idx).map(b => b.innerText.trim()).filter(Boolean).join('\\n');
  const token = g.token;
  let ins = g.instruction || '';
  if (g.attempt > 0) ins = (ins ? ins + '。' : '') + '换一种写法，不要和上一次重复';
  const payload = { action: 'continue', prev: prev, text: text, instruction: ins };
  streamAi(payload, delta => {
    if (!ghost || ghost.token !== token || !delta) return;
    g.full += delta;
    g.span.textContent = g.full.replace(/^\\s+/, '');
  }, ac ? ac.signal : undefined).then(full => {
    if (ghostAbort === ac) ghostAbort = null;
    if (!ghost || ghost.token !== token) return;
    const result = String(full || '').trim();
    if (!result) throw new Error('AI 没有返回内容');
    g.full = result; g.ready = true;
    g.span.textContent = result;
    setGhostBarLoading(false);
    showGhostBar(g.span.getBoundingClientRect());
  }).catch(err => {
    if (ghostAbort === ac) ghostAbort = null;
    if (!ghost || ghost.token !== token) return;
    if (err && err.message === '已取消') return;
    dismissGhost({ keepCaret: true });
    toast('AI 续写失败：' + err.message, { icon: 'spark', duration: 4500 });
  });
}
` + s.slice(j)
  }
}

/* ---------------- 9d. ghost cancel button, ready-state copy ---------------- */
rep(`              <button class="gb-btn" id="gbRegen" title="换一种写法">换个说法</button>`,
`              <button class="gb-btn" id="gbCancel" title="停止本次续写">停止</button>
              <button class="gb-btn" id="gbRegen" title="换一种写法">换个说法</button>`)
rep(`  $('#gbAccept').disabled = loading;`, `  $('#gbAccept').disabled = loading;
  $('#gbStatus').textContent = loading ? '正在续写…（可点「停止」取消）' : '建议已生成 · Tab 采纳 · Esc 忽略';`)
rep(`$('#gbAccept').addEventListener('click', acceptGhost);`, `$('#gbAccept').addEventListener('click', acceptGhost);
$('#gbCancel').addEventListener('click', () => dismissGhost({ keepCaret: true }));`)
rep(`function dismissGhost(opts){
  opts = opts || {};
  if (!ghost) return;`, `function dismissGhost(opts){
  opts = opts || {};
  if (!ghost) return;
  stopGhostRequest();`)
rep(`.gb-hint{`, `.ghost-bar.ready #gbCancel{display:none}
.gb-hint{`)

/* ---------------- 9e. AI full-document polish ---------------- */
rep(`if (e.target.closest('#aiFullBtn')) { toast('原型演示：AI 全文润色会逐段润色正文文字，保留标题、列表、表格与图片结构', { icon: 'spark', duration: 3200 }); return; }`,
  `if (e.target.closest('#aiFullBtn')) { polishWholeDoc(); return; }`)
rep('/* ================= context menu ================= */', `/* ================= AI full-document polish ================= */
let polishing = false;
function polishTargets(){
  const cands = $$('p, h2, h3, h4, li', paper).filter(el => {
    if (el.classList.contains('doc-meta')) return false;
    if (!(el.textContent || '').trim()) return false;
    if (el.tagName === 'LI' && el.querySelector('ul,ol,p,div,table')) return false;
    if (el.querySelector('p,ul,ol,li,div,h1,h2,h3,h4,blockquote,table,img,hr')) return false;
    return true;
  });
  return cands.filter(el => !cands.some(o => o !== el && o.contains(el)));
}
function polishWholeDoc(){
  if (polishing) { toast('正在润色，请稍候…', { duration: 1800 }); return; }
  const doc = currentDoc(); if (!doc || state.view !== 'editor') return;
  if (ghost) dismissGhost();
  const targets = polishTargets();
  if (!targets.length) { toast('没有可润色的正文段落', { duration: 2400 }); return; }
  openModal({
    title: 'AI 全文润色', okText: '开始润色',
    body: '<p class="modal-text">将逐段润色正文里的 <b>' + targets.length + '</b> 个段落，保留标题、列表、表格与图片的结构；<br>段落内局部的加粗、颜色等格式会按润色后的文字重写。<br>润色结果会替换正文，可以用「撤销」恢复。</p>',
    onOk: () => { runPolish(doc, targets); }
  });
}
function runPolish(doc, targets){
  if (polishing) return;
  polishing = true;
  const sources = targets.map(el => el.textContent.replace(/\\s+/g, ' ').trim());
  const snapshot = serializePaper();
  const btn = $('#aiFullBtn'); if (btn) btn.disabled = true;
  toast('AI 正在逐段润色…', { icon: 'spark', duration: 2800 });
  api('/ai/polish', { method: 'POST', body: JSON.stringify({ blocks: sources }) }).then(j => {
    if (state.currentDocId !== doc.id || state.view !== 'editor') { toast('文档已切换，已放弃本次润色结果', { duration: 3000 }); return; }
    if (serializePaper() !== snapshot) { toast('润色期间正文有改动，已放弃本次结果，请重试', { duration: 3600 }); return; }
    const results = Array.isArray(j.results) ? j.results : [];
    if (results.length !== targets.length) throw new Error('AI 返回的段落数量与原文不一致，请重试');
    const nextTexts = targets.map((el, i) => {
      const raw = String(results[i] == null ? '' : results[i]);
      const clean = raw.replace(/\\r\\n?/g, ' ').replace(/\\s+/g, ' ').trim();
      return clean && clean !== sources[i] ? clean : '';
    });
    if (!nextTexts.some(Boolean)) { toast('AI 认为正文已经不错，没有给出改动', { icon: 'spark', duration: 2800 }); return; }
    let changed = 0;
    aiHistory.push({ docId: doc.id, html: snapshot });
    targets.forEach((el, i) => { if (nextTexts[i]) { el.textContent = nextTexts[i]; changed++; } });
    syncDoc(); setSaveIndicator('saved'); renderProps(); updateStatus(); updateTopbar();
    savedRange = null;
    toast('AI 已润色全文（改动 ' + changed + ' 段）', { icon: 'spark', duration: 5600, action: '撤销', onAction: undoAI });
  }).catch(err => {
    toast('AI 全文润色失败：' + err.message, { icon: 'spark', duration: 4400 });
  }).finally(() => {
    polishing = false;
    if (btn) btn.disabled = false;
  });
}

/* ================= context menu ================= */`)

/* ---------------- 9b. real .docx export ---------------- */
{
  const a = `function exportDoc(id){`
  const b = `/* ================= library events ================= */`
  const i = s.indexOf(a), j = s.indexOf(b, i)
  if (i < 0 || j < 0) misses.push('MISS: exportDoc block')
  else {
    s = s.slice(0, i) + `let exportingId = null;
async function exportDoc(id){
  const doc = getDoc(id); if (!doc) return;
  if (exportingId) { toast('上一份文档还在导出，请稍候', { duration: 1800 }); return; }
  exportingId = id;
  if (state.view === 'editor' && state.currentDocId === id) { try { syncDoc(); } catch (e) {} }
  const btn = $('#exportTopBtn'); if (btn && state.currentDocId === id) btn.disabled = true;
  toast('正在生成 Word 文档…', { duration: 1800 });
  try {
    const j = await api('/export', { method: 'POST', body: JSON.stringify({
      title: doc.title || '文档', content: doc.content || '',
      options: { indent: doc.indent !== false, lh: doc.lh || '1.9', margin: doc.margin || 'normal' }
    }) });
    const bin = atob(String(j.dataBase64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: j.mime || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = j.filename || ((doc.title || '文档') + '.docx');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('已导出《' + doc.title + '》为 Word 文档（.docx，' + Math.max(1, Math.round((j.bytes || bytes.length) / 1024)) + ' KB）', { duration: 2800 });
  } catch (e) {
    toast('导出失败：' + e.message, { duration: 3800 });
  } finally {
    exportingId = null;
    if (btn) btn.disabled = false;
  }
}
let exportingMdId = null;
async function exportMd(id){
  const doc = getDoc(id); if (!doc) return;
  if (exportingMdId) { toast('上一份文档还在导出，请稍候', { duration: 1800 }); return; }
  exportingMdId = id;
  if (state.view === 'editor' && state.currentDocId === id) { try { syncDoc(); } catch (e) {} }
  const btn = $('#exportMdTopBtn'); if (btn && state.currentDocId === id) btn.disabled = true;
  try {
    const j = await api('/export-md', { method: 'POST', body: JSON.stringify({ title: doc.title || '文档', content: doc.content || '' }) });
    const bin = atob(String(j.dataBase64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = j.filename || ((doc.title || '文档') + '.md');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('已导出《' + doc.title + '》为 Markdown（.md，' + Math.max(1, Math.round((j.bytes || bytes.length) / 1024)) + ' KB）', { duration: 2800 });
  } catch (e) {
    toast('导出 Markdown 失败：' + e.message, { duration: 3800 });
  } finally {
    exportingMdId = null;
    if (btn) btn.disabled = false;
  }
}

` + s.slice(j)
  }
}

/* ---------------- 9c. image & table insertion ---------------- */
rep('<input type="file" id="fileInput" class="hidden" accept=".docx,.doc,.txt,.md,.markdown,.html,.htm">',
  '<input type="file" id="fileInput" class="hidden" accept=".docx,.doc,.txt,.md,.markdown,.html,.htm">\n<input type="file" id="imageInput" class="hidden" accept="image/png,image/jpeg,image/gif">')

rep(`  const ins = e.target.closest('[data-insert]');
  if (ins) {
    const k = ins.dataset.insert;
    if (k === 'hr') execCmd('insertHorizontalRule');
    else if (k === 'quote') execCmd('formatBlock', '<blockquote>');
    else if (k === 'date') execCmd('insertText', todayStr());
    else toast('原型演示：图片 / 表格插入待接入', { duration: 2400 });
    return;
  }`, `  const ins = e.target.closest('[data-insert]');
  if (ins) {
    const k = ins.dataset.insert;
    if (k === 'hr') execCmd('insertHorizontalRule');
    else if (k === 'quote') execCmd('formatBlock', '<blockquote>');
    else if (k === 'date') execCmd('insertText', todayStr());
    else if (k === 'image') openImagePicker();
    else if (k === 'table') openTableDialog();
    return;
  }`)

rep('/* ================= library events ================= */', `/* ================= insert image / table ================= */
let pendingInsertRange = null;
function captureInsertRange(){
  const s = getSelection();
  if (s.rangeCount && inPaper(s.getRangeAt(0).commonAncestorContainer)) return s.getRangeAt(0).cloneRange();
  if (savedRange && inPaper(savedRange.commonAncestorContainer)) return savedRange.cloneRange();
  return null;
}
function readFileAsDataURL(f){
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(new Error('读取文件失败')); r.readAsDataURL(f); });
}
function loadImage(src){
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('图片无法读取')); im.src = src; });
}
function scaleImageDims(w, h){
  const k = Math.min(1, 520 / Math.max(1, w));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}
async function prepareImage(f){
  if (!/^image\\/(png|jpeg|gif)$/i.test(f.type || '')) throw new Error('只支持 PNG / JPEG / GIF 图片');
  if (f.size > 20 * 1024 * 1024) throw new Error('图片文件太大（最大 20 MB）');
  if (f.type === 'image/gif') {
    const gifUrl = await readFileAsDataURL(f);
    if (gifUrl.length <= 1800000) {
      const im = await loadImage(gifUrl);
      return { dataUrl: gifUrl, ...scaleImageDims(im.naturalWidth, im.naturalHeight) };
    }
  }
  const objUrl = URL.createObjectURL(f);
  let im;
  try { im = await loadImage(objUrl); } catch (e) { URL.revokeObjectURL(objUrl); throw e; }
  const nw = im.naturalWidth || 1, nh = im.naturalHeight || 1;
  const ratio = Math.min(1, 1280 / Math.max(nw, nh));
  const cw = Math.max(1, Math.round(nw * ratio)), ch = Math.max(1, Math.round(nh * ratio));
  const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch;
  canvas.getContext('2d').drawImage(im, 0, 0, cw, ch);
  URL.revokeObjectURL(objUrl);
  const keepPng = f.type === 'image/png' && f.size <= 900 * 1024;
  const attempts = keepPng ? [['image/png', undefined], ['image/jpeg', 0.85], ['image/jpeg', 0.72], ['image/jpeg', 0.6]] : [['image/jpeg', 0.85], ['image/jpeg', 0.72], ['image/jpeg', 0.6]];
  let dataUrl = '';
  for (const [type, q] of attempts) {
    dataUrl = canvas.toDataURL(type, q);
    if (dataUrl.length <= 2600000) return { dataUrl, ...scaleImageDims(cw, ch) };
  }
  throw new Error('图片压缩后仍然过大，请换一张小一点的图片');
}
function openImagePicker(){
  pendingInsertRange = captureInsertRange();
  const inp = $('#imageInput'); if (!inp) return;
  inp.value = ''; inp.click();
}
function insertHtmlAt(range, html){
  paper.focus({ preventScroll: true });
  const sel = getSelection();
  let r = (range && inPaper(range.commonAncestorContainer)) ? range.cloneRange() : null;
  if (!r) { r = document.createRange(); r.selectNodeContents(paper); r.collapse(false); }
  sel.removeAllRanges(); sel.addRange(r);
  let ok = false;
  try { ok = document.execCommand('insertHTML', false, html); } catch (e) { ok = false; }
  if (!ok) {
    const tpl = document.createElement('template'); tpl.innerHTML = html;
    const nodes = Array.from(tpl.content.childNodes);
    const frag = document.createDocumentFragment();
    nodes.forEach(n => frag.appendChild(n));
    const last = nodes[nodes.length - 1] || null;
    r.deleteContents(); r.insertNode(frag);
    if (last) { const nr = document.createRange(); nr.setStartAfter(last); nr.collapse(true); sel.removeAllRanges(); sel.addRange(nr); savedRange = nr.cloneRange(); }
    onPaperEdited(false);
  }
}
function openTableDialog(){
  const range = captureInsertRange();
  openModal({
    title: '插入表格', okText: '插入',
    body: '<div class="modal-row"><label for="tblRows">行数</label><input id="tblRows" class="modal-input" type="number" min="1" max="12" value="3"></div>' +
      '<div class="modal-row"><label for="tblCols">列数</label><input id="tblCols" class="modal-input" type="number" min="1" max="8" value="3"></div>' +
      '<p class="modal-text" style="margin-top:12px">表格会插入到光标位置，插入后可直接在单元格里输入文字。</p>',
    onOk: () => {
      const rows = Math.max(1, Math.min(12, parseInt(($('#tblRows') || {}).value, 10) || 3));
      const cols = Math.max(1, Math.min(8, parseInt(($('#tblCols') || {}).value, 10) || 3));
      let html = '<table id="__newTbl"><tbody>';
      for (let r = 0; r < rows; r++) { html += '<tr>'; for (let c = 0; c < cols; c++) html += '<td><br></td>'; html += '</tr>'; }
      html += '</tbody></table><p><br></p>';
      insertHtmlAt(range, html);
      const tbl = paper.querySelector('#__newTbl');
      if (tbl) {
        tbl.removeAttribute('id');
        const cell = tbl.querySelector('td,th');
        if (cell) {
          const r2 = document.createRange(); r2.selectNodeContents(cell); r2.collapse(true);
          const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(r2); savedRange = r2.cloneRange();
        }
      }
      toast('已插入 ' + rows + ' × ' + cols + ' 表格，可直接在单元格里输入', { duration: 2200 });
    }
  });
}
document.addEventListener('change', e => {
  if (!e.target || e.target.id !== 'imageInput') return;
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  const range = pendingInsertRange; pendingInsertRange = null;
  if (!f) return;
  prepareImage(f).then(img => {
    const alt = String(f.name || '图片').replace(/\\.[^.]+$/, '').slice(0, 80);
    insertHtmlAt(range, '<img src="' + img.dataUrl + '" alt="' + esc(alt) + '" width="' + img.width + '" height="' + img.height + '">');
    toast('已插入图片', { duration: 1800 });
  }).catch(err => toast('插入图片失败：' + err.message, { duration: 3800 }));
});

/* ================= library events ================= */`)

/* ---------------- 9f. theme persistence + AI proofread ---------------- */
rep(`function saveTheme(id){
  state.theme = id;
}`, `function saveTheme(id){
  state.theme = id;
  api('/meta', { method: 'POST', body: JSON.stringify({ theme: id }) }).catch(e => toast('保存主题失败：' + e.message, { duration: 3200 }));
}`)
rep(`function requestProofread(blocks){
  return Promise.resolve({ findings: [], model: '' });
}`, `function requestProofread(blocks){
  return api('/ai/proofread', { method: 'POST', body: JSON.stringify({ blocks: blocks }) });
}`)
rep(`  const sources = targets.map(el => el.textContent.replace(/\\s+/g, ' ').trim());
  const snapshot = serializePaper();`, `  const sources = targets.map(el => el.textContent.replace(/\\s+/g, ' ').trim());
  clearTypoReview();
  const snapshot = serializePaper();`)

/* ---------------- 10. boot ---------------- */
{
  const a = `/* ================= boot ================= */`
  const i = s.indexOf(a)
  const j = s.indexOf('</script>', i)
  if (i < 0 || j < 0) misses.push('MISS: boot block')
  else {
    const boot = `/* ================= boot ================= */
let libraryRefreshBusy = false;
function applyStatePayload(j, single){
  if (!j) return;
  state.docs = single ? (j.doc ? [j.doc] : []).slice() : (j.docs || []).slice();
  state.groups = j.groups || [];
  state.groupColors = j.groupColors || {};
  state.tags = j.tags || [];
  state.ai = j.ai || {};
  if (j.theme) applyTheme(j.theme);
}
function readPrefilledEditor(){
  const el = document.querySelector('meta[name="doclib-boot"]');
  if (!el || !el.content) return null;
  try {
    const bin = atob(el.content);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const j = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    return j && j.doc ? j : null;
  } catch (e) { return null; }
}
async function refreshLibraryFromServer(){
  if (libraryRefreshBusy) return;
  if (!$('#popover').classList.contains('hidden') || !$('#modal').classList.contains('hidden')) return;
  libraryRefreshBusy = true;
  try {
    const j = await api('/state');
    applyStatePayload(j, false);
    if (state.view === 'library' && document.visibilityState === 'visible') renderLibrary();
  } catch (err) {}
  finally { libraryRefreshBusy = false; }
}
async function bootFromServer(){
  const params = new URLSearchParams(location.search);
  const docId = params.get('doc');
  if (docId) {
    // Standalone editor window: the host inlines the document and theme (meta doclib-boot),
    // so the window can paint the editor on its first frame without fetching /state.
    let j = readPrefilledEditor();
    if (!j) {
      try { j = await api('/doc?id=' + encodeURIComponent(docId)); } catch (err) {
        if (!/不存在/.test((err && err.message) || '')) toast('连接文档库后端失败：' + err.message, { duration: 6000 });
        j = null;
      }
    }
    if (j && j.doc) applyStatePayload(j, true);
    document.body.classList.add('standalone');
    if (j && j.doc && getDoc(docId)) { openEditor(docId, { newDoc: params.get('new') === '1' }); return; }
    toast('文档不存在或已被删除', { duration: 5200 });
    return;
  }
  try {
    const j = await api('/state');
    applyStatePayload(j, false);
  } catch (err) {
    toast('连接文档库后端失败：' + err.message, { duration: 6000 });
  }
  renderLibrary();
  setInterval(() => { if (state.view === 'library' && document.visibilityState === 'visible') refreshLibraryFromServer(); }, 4000);
  window.addEventListener('focus', () => { if (state.view === 'library') refreshLibraryFromServer(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.view === 'library') refreshLibraryFromServer(); });
}
bootFromServer();
})();
`
    s = s.slice(0, i) + boot + s.slice(j)
  }
}

/* ---------------- 11. close button bindings ---------------- */
rep(`$('#backBtn').addEventListener('click', closeEditor);`, `$('#backBtn').addEventListener('click', closeEditor);
$('#closeLibBtn').addEventListener('click', closeEmbed);
$('#closeEdBtn').addEventListener('click', closeEmbed);`)

/* ---------------- 12. sanitize content before it enters the editor ---------------- */
rep('  paper.innerHTML = doc.content;', '  paper.innerHTML = sanitizeDocHtml(doc.content);')

if (misses.length) {
  console.error('build-ui: ' + misses.length + ' replacement(s) missed:')
  misses.forEach(m => console.error(' -', m))
  process.exit(1)
}
// The page is served with a CSP whose script-src is the sha256 of its single inline
// script block, so there must be exactly one block and it must parse.
const scripts = [...s.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
if (scripts.length !== 1 || /<script[^>]*\ssrc=/i.test(s)) {
  console.error('build-ui: expected exactly one inline <script> block, found ' + scripts.length)
  process.exit(1)
}
try {
  new vm.Script(scripts[0][1], { filename: 'ui/app.html' })
} catch (err) {
  console.error('build-ui: inline script has a syntax error:', err.message)
  process.exit(1)
}
if (process.argv.includes('--check')) {
  let current = ''
  try { current = fs.readFileSync(OUT, 'utf8') } catch {}
  if (current !== s) {
    console.error('build-ui --check: ui/app.html is stale; run `npm run build`')
    process.exit(1)
  }
  console.log('build-ui --check: ui/app.html is up to date')
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, s)
  console.log('written', path.relative(ROOT, OUT), s.length, 'bytes; replacements ok; inline script syntax ok')
}
