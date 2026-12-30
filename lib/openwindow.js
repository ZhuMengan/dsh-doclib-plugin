/**
 * dsh-doclib-plugin — open the standalone editor in a brand-new browser window.
 *
 * DSH desktop (Electron) denies `window.open` from plugin content, so the host asks the OS
 * to launch a new browser window pointed at the local web server origin. Edge / Chrome are
 * preferred (new top-level window), with a default-browser fallback. Set DOCLIB_NO_BROWSER=1
 * to skip the launch (used by the host tests).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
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

export function launchBrowserWindow(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return { launched: false, reason: 'bad-url' }
  if (process.env.DOCLIB_NO_BROWSER === '1') return { launched: false, skipped: true }

  const platform = process.platform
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
      if (runDetached(exe, ['--new-window', url])) return { launched: true, via: path.basename(exe) }
    }
    // last resort: the user's default browser (usually a new tab in the existing window)
    if (runDetached(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'start', '""', '"' + url + '"'])) return { launched: true, via: 'default-browser' }
    return { launched: false }
  }

  if (platform === 'darwin') {
    if (exists('/Applications/Microsoft Edge.app') && runDetached('open', ['-na', 'Microsoft Edge', '--args', '--new-window', url])) return { launched: true, via: 'Microsoft Edge' }
    if (exists('/Applications/Google Chrome.app') && runDetached('open', ['-na', 'Google Chrome', '--args', '--new-window', url])) return { launched: true, via: 'Google Chrome' }
    if (runDetached('open', [url])) return { launched: true, via: 'default-browser' }
    return { launched: false }
  }

  // linux and other unix desktops
  const bins = [
    ['microsoft-edge', ['--new-window', url]],
    ['google-chrome', ['--new-window', url]],
    ['chromium', ['--new-window', url]],
    ['chromium-browser', ['--new-window', url]],
    ['xdg-open', [url]],
  ]
  for (const [bin, args] of bins) {
    if (runDetached(bin, args)) return { launched: true, via: bin }
  }
  return { launched: false }
}
