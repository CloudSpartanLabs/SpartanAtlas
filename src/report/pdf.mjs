// Prints an HTML page to PDF with a Chromium-based browser already on the machine
// (Chrome, Edge, Chromium or Brave), in headless mode. SpartanAtlas adds no PDF
// library: the browser renders the same details page you open on screen. The page
// is a local file and loads nothing from the network.
//
// Works on Linux, macOS and Windows. The browser always runs with a new, empty
// profile in a temporary folder, so an open browser window (which holds the
// default profile) cannot take over the print job, and the user's own profile is
// never read or changed. The folder is removed afterwards.

import { spawnSync } from 'node:child_process';
import { childEnv } from '../util/child-env.mjs';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, posix, win32 } from 'node:path';
import { homedir, tmpdir } from 'node:os';

/** Look up an environment variable; Windows names are case-insensitive. */
function envGet(env, name) {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/**
 * Browsers to try on `platform`, in order. Entries with a path separator are full
 * paths; bare names are looked up on PATH. Pure, so it can be tested on any OS.
 */
export function browserCandidates(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'win32') {
    const pf = envGet(env, 'ProgramFiles') ?? 'C:\\Program Files';
    const pf86 = envGet(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    const local = envGet(env, 'LOCALAPPDATA') ?? win32.join(envGet(env, 'USERPROFILE') ?? home, 'AppData', 'Local');
    const roots = [...new Set([pf86, pf, local])];
    const apps = [
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Chromium', 'Application', 'chrome.exe'],
      ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
    ];
    // Edge ships with Windows, so it comes first; each browser is tried in every install root.
    return [...apps.flatMap((parts) => roots.map((r) => win32.join(r, ...parts))), 'msedge', 'chrome'];
  }
  if (platform === 'darwin') {
    const apps = [
      ['Google Chrome.app', 'Google Chrome'],
      ['Microsoft Edge.app', 'Microsoft Edge'],
      ['Chromium.app', 'Chromium'],
      ['Brave Browser.app', 'Brave Browser'],
    ];
    const roots = ['/Applications', posix.join(home, 'Applications')];
    return [
      ...apps.flatMap(([app, bin]) => roots.map((r) => posix.join(r, app, 'Contents', 'MacOS', bin))),
      'google-chrome', 'chromium',
    ];
  }
  // Linux and other Unix systems. Snap packages come last: a snap browser can only
  // read and write files in your home folder (see docs/platforms.md).
  return [
    'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
    'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'brave',
    '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/snap/bin/chromium', '/snap/bin/brave',
  ];
}

/** First path printed by `where` (Windows: several lines, CRLF) or `which`. */
export function firstPathLine(stdout) {
  return String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;
}

function onPath(cmd, platform = process.platform) {
  if (cmd.includes('/') || cmd.includes('\\')) return existsSync(cmd) ? cmd : null;
  const r = spawnSync(platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true, env: childEnv() });
  if (r.status !== 0) return null;
  const found = firstPathLine(r.stdout);
  return found && existsSync(found) ? found : null;
}

/** The browser to print with: SPARTANATLAS_BROWSER, else the first one found. */
export function findBrowser(platform = process.platform, env = process.env) {
  const chosen = envGet(env, 'SPARTANATLAS_BROWSER');
  if (chosen) return onPath(chosen, platform);
  for (const c of browserCandidates(platform, env)) {
    const found = onPath(c, platform);
    if (found) return found;
  }
  return null;
}

/** A new, empty browser profile folder. Remove it with removeProfileDir. */
export function makeProfileDir(base = tmpdir()) {
  return mkdtempSync(join(base, 'spartanatlas-browser-'));
}

/** Remove a profile folder. Retries, because browser helper processes can hold files briefly on Windows. */
export function removeProfileDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Wait until `file` exists with a size that has stopped changing, up to `ms`. */
function waitForFile(file, ms) {
  const until = Date.now() + ms;
  let last = -1;
  while (Date.now() < until) {
    const size = existsSync(file) ? statSync(file).size : -1;
    if (size > 0 && size === last) return true;
    last = size;
    sleep(200);
  }
  return existsSync(file) && statSync(file).size > 0;
}

export const PRINT_TIMEOUT_MS = 180000;

/** The browser arguments for one print job. */
export function printArgs(htmlPath, pdfPath, profileDir) {
  return [
    '--headless=new', `--user-data-dir=${profileDir}`,
    '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--metrics-recording-only',
    '--disable-component-update', '--disable-default-apps', '--mute-audio',
    '--no-pdf-header-footer', '--run-all-compositor-stages-before-draw', '--virtual-time-budget=10000',
    `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href,
  ];
}

/** Print `htmlPath` to `pdfPath`. Throws with a readable message on failure. */
export function printToPdf(htmlPath, pdfPath, { browser = findBrowser(), timeoutMs = PRINT_TIMEOUT_MS } = {}) {
  if (!browser) {
    const e = new Error('No Chrome, Edge or Chromium found to print the PDF. Install one, or set SPARTANATLAS_BROWSER to its path. The HTML report was still written.');
    e.code = 'SPARTANATLAS_NO_BROWSER';
    throw e;
  }
  // Never mistake an older PDF at the same path for this run's result.
  rmSync(pdfPath, { force: true });
  const profile = makeProfileDir();
  let r;
  try {
    r = spawnSync(browser, printArgs(htmlPath, pdfPath, profile), {
      encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      // The browser needs no credential this process may have been given.
      env: childEnv(),
    });
    // The browser has exited; allow a moment for the finished file to appear.
    if (!r.error) waitForFile(pdfPath, 5000);
  } finally {
    removeProfileDir(profile);
  }
  if (r.error || !existsSync(pdfPath) || statSync(pdfPath).size === 0) {
    const timedOut = r.error?.code === 'ETIMEDOUT';
    const why = timedOut ? ` It did not finish within ${Math.round(timeoutMs / 1000)} seconds.`
      : r.error ? ` ${r.error.message}` : r.status ? ` Exit code ${r.status}.` : '';
    const tail = r.stderr ? `\n${r.stderr.trim().split(/\r?\n/).slice(-3).join('\n')}` : '';
    const e = new Error(`The browser (${browser}) did not write the PDF.${why}${tail}`);
    e.code = timedOut ? 'SPARTANATLAS_PDF_TIMEOUT' : 'SPARTANATLAS_PDF_FAILED';
    throw e;
  }
  return { browser, pdfPath };
}
