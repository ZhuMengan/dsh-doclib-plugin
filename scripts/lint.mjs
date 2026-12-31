// Dependency-free sanity checks for the plugin package.
// Run with: npm run lint   (or: node scripts/lint.mjs)
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const fail = msg => problems.push(msg)
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = rel => fs.existsSync(path.join(ROOT, rel))

/* ---------- package.json ---------- */
let pkg
try { pkg = JSON.parse(read('package.json')) } catch (e) { fail('package.json is not valid JSON: ' + e.message) }
if (pkg) {
  for (const key of ['name', 'version', 'description', 'license', 'type', 'main', 'exports', 'files', 'engines', 'scripts', 'dsh', 'peerDependencies', 'dependencies']) {
    if (!(key in pkg)) fail('package.json missing "' + key + '"')
  }
  if (pkg.type !== 'module') fail('package.json type must be "module"')
  if (pkg.license !== 'SEE LICENSE IN LICENSE') fail('license should point at LICENSE (custom SPDX)')
  if (!pkg.dsh || !pkg.dsh.bundle || pkg.dsh.bundle.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must point at ./cordis.patch.yml')
  if (!pkg.dsh || !pkg.dsh.client || pkg.dsh.client.platform !== 'web') fail('dsh.client.platform must be "web"')
  for (const f of ['lib/index.js', 'lib/client.js', 'ui/app.html', 'cordis.patch.yml', 'LICENSE', 'README.md']) {
    if (!exists(f)) fail('missing file: ' + f)
    if (f !== 'LICENSE' && f !== 'README.md' && !(pkg.files || []).some(p => f === p || f.startsWith(p.replace(/\/$/, '') + '/'))) {
      fail('file not covered by package.json "files": ' + f)
    }
  }
  for (const dep of ['mammoth', 'jszip']) {
    if (!pkg.dependencies || !pkg.dependencies[dep]) fail('runtime dependency missing: ' + dep)
  }
  for (const peer of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-tools']) {
    if (!pkg.peerDependencies || !pkg.peerDependencies[peer]) fail('peer dependency missing: ' + peer)
    if (!pkg.devDependencies || !pkg.devDependencies[peer]) fail('dev dependency missing (for local dev/tests): ' + peer)
  }
  for (const dep of Object.keys(pkg.dependencies || {})) {
    if (dep.startsWith('@deepseek-ai/')) fail('DSH runtime packages must be peers, not dependencies: ' + dep)
  }
}

/* ---------- cordis patch ---------- */
if (pkg && exists('cordis.patch.yml')) {
  const patch = read('cordis.patch.yml')
  if (!patch.includes('name: ' + pkg.name)) fail('cordis.patch.yml does not reference ' + pkg.name)
}

/* ---------- JS syntax (node --check) ---------- */
const jsFiles = []
for (const dir of ['lib', 'scripts', 'test']) {
  if (!exists(dir)) continue
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    if (/\.(?:m?js)$/.test(name)) jsFiles.push(dir + '/' + name)
  }
}
for (const rel of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' })
  } catch (e) {
    fail('syntax error in ' + rel + ': ' + String(e.stderr || e.message).split('\n').slice(0, 4).join(' '))
  }
}

/* ---------- source hygiene ---------- */
const scanRules = [
  [/\bdebugger\b/, 'debugger statement'],
  [/\beval\s*\(/, 'eval() call'],
  [/\bnew\s+Function\s*\(/, 'new Function()'],
  [/\bconsole\.debug\s*\(/, 'console.debug left in code'],
  [/debug\.log/, 'debug log leftovers'],
]
for (const rel of jsFiles) {
  if (rel === 'scripts/lint.mjs') continue // this file defines the forbidden patterns
  const text = read(rel)
  for (const [re, label] of scanRules) if (re.test(text)) fail(rel + ': forbidden ' + label)
}

/* ---------- built UI page ---------- */
if (exists('ui/app.html')) {
  const html = read('ui/app.html')
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  if (scripts.length !== 1) fail('ui/app.html must contain exactly one inline <script> block (found ' + scripts.length + ')')
  else {
    try { new vm.Script(scripts[0][1], { filename: 'ui/app.html' }) } catch (e) { fail('ui/app.html inline script: ' + e.message) }
  }
  if (/<script[^>]*\ssrc=/i.test(html)) fail('ui/app.html must not load external scripts (CSP forbids them)')
  // inline <link rel="icon" href="data:..."> is allowed (app-window favicon); anything else loading a href is not
  if (/<link[^>]*\shref=/i.test(html.replace(/<link[^>]*\srel="icon"[^>]*>/gi, ''))) fail('ui/app.html must not load external stylesheets')
  if (/<link[^>]*\shref=["']?(?:https?:)?\/\//i.test(html)) fail('ui/app.html must not reference external resources')
  if (/原型演示|暂未接入|暂未支持/.test(html)) fail('ui/app.html still contains prototype placeholder copy')
  if (!/^<!doctype html>/i.test(html.trimStart())) fail('ui/app.html should start with <!doctype html>')
  try { execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-ui.mjs'), '--check'], { cwd: ROOT, stdio: 'pipe' }) } catch (e) { fail('ui/app.html is stale or build-ui failed: ' + String(e.stderr || e.message).slice(0, 300)) }
}

/* ---------- docs ---------- */
if (exists('LICENSE')) {
  const lic = read('LICENSE')
  if (!/MITNC|NO CLAUDE/i.test(lic)) fail('LICENSE does not look like MITNC-1.0')
}
if (exists('README.md')) {
  const r = read('README.md')
  for (const needle of ['MITNC', 'npm run build', 'npm test']) {
    if (!r.includes(needle)) fail('README.md should mention ' + needle)
  }
}

if (problems.length) {
  console.error('LINT FAILED (' + problems.length + '):')
  for (const p of problems) console.error(' - ' + p)
  process.exit(1)
}
console.log('lint ok: ' + jsFiles.length + ' js files checked, ui/app.html verified')
