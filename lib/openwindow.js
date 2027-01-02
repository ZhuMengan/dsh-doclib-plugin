/**
 * dsh-doclib-plugin — open the standalone editor in an app-style desktop window.
 *
 * DSH desktop (Electron) denies `window.open` from plugin content, so the host launches
 * Edge / Chrome in app mode (`--app=<url>`) with a dedicated profile owned by doclib:
 * a chrome-less window (no tabs, no address bar, no bookmarks bar) titled with the document
 * name, looking like a native writing app. Edge / Chrome are preferred; only if neither is
 * installed do we fall back to the system default browser. Set DOCLIB_NO_BROWSER=1 to skip
 * the launch (used by the host tests).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function exists(file) {
  try { fs.accessSync(file); return true } catch { return false }
}

function runDetached(cmd, args) {
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    if (typeof child.unref === 'function') child.unref()
    return true
  } catch {
    return false
  }
}

/** Dedicated browser profile for doclib app windows, so they never mix with the user's browser tabs. */
export function appProfileDir() {
  const env = process.env
  if (process.platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'dsh-doclib', 'app-window')
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-doclib', 'app-window')
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'dsh-doclib', 'app-window')
}

/** Chromium app-mode flags: frameless-ish app window (title bar only), fixed initial size, no first-run UI. */
export function appWindowArgs(url, profileDir) {
  return [
    '--app=' + url,
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1240,860',
    '--disable-features=Translate,msEdgeFirstRunExperience',
    // Keep the dedicated editor profile lean so a cold window spends its startup budget on the page:
    // no extensions, sync, component updates or background networking.
    '--disable-extensions',
    '--disable-sync',
    '--disable-component-update',
    '--disable-default-apps',
    '--no-service-autorun',
    '--disable-background-networking',
    '--disable-component-extensions-with-background-pages',
  ]
}

export function launchBrowserWindow(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return { launched: false, reason: 'bad-url' }
  if (process.env.DOCLIB_NO_BROWSER === '1') return { launched: false, skipped: true }

  const platform = process.platform
  const profileDir = appProfileDir()
  const args = appWindowArgs(url, profileDir)

  if (platform === 'win32') {
    const env = process.env
    const candidates = [
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter(Boolean)
    const exe = candidates.find(exists)
    if (exe) {
      if (runDetached(exe, args)) return { launched: true, via: path.basename(exe), mode: 'app' }
    }
    // last resort: the user's default browser (opens as a regular page)
    if (runDetached(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'start', '""', '"' + url + '"'])) return { launched: true, via: 'default-browser', mode: 'browser' }
    return { launched: false }
  }

  if (platform === 'darwin') {
    if (exists('/Applications/Microsoft Edge.app') && runDetached('open', ['-na', 'Microsoft Edge', '--args', ...args])) return { launched: true, via: 'Microsoft Edge', mode: 'app' }
    if (exists('/Applications/Google Chrome.app') && runDetached('open', ['-na', 'Google Chrome', '--args', ...args])) return { launched: true, via: 'Google Chrome', mode: 'app' }
    if (runDetached('open', [url])) return { launched: true, via: 'default-browser', mode: 'browser' }
    return { launched: false }
  }

  // linux and other unix desktops
  const bins = [
    ['microsoft-edge', args],
    ['google-chrome', args],
    ['chromium', args],
    ['chromium-browser', args],
    ['xdg-open', [url]],
  ]
  for (const [bin, a] of bins) {
    if (runDetached(bin, a)) return { launched: true, via: bin, mode: bin === 'xdg-open' ? 'browser' : 'app' }
  }
  return { launched: false }
}
