// Prints an HTML page to PDF with a Chromium-based browser already on the machine
// (Chrome, Edge or Chromium), in headless mode. SpartanAtlas adds no PDF library:
// the browser renders the same details page you open on screen. The page is a
// local file and loads nothing from the network.

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CANDIDATES = {
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  win32: [
    join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
};

function onPath(cmd) {
  if (cmd.includes('/') || cmd.includes('\\')) return existsSync(cmd) ? cmd : null;
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() || null : null;
}

/** The browser to print with: SPARTANATLAS_BROWSER, else the first one found. */
export function findBrowser() {
  if (process.env.SPARTANATLAS_BROWSER) return onPath(process.env.SPARTANATLAS_BROWSER);
  for (const c of CANDIDATES[process.platform] ?? CANDIDATES.linux) {
    const found = onPath(c);
    if (found) return found;
  }
  return null;
}

/** Print `htmlPath` to `pdfPath`. Throws with a readable message on failure. */
export function printToPdf(htmlPath, pdfPath, { browser = findBrowser() } = {}) {
  if (!browser) {
    const e = new Error('No Chrome, Edge or Chromium found to print the PDF. Install one, or set SPARTANATLAS_BROWSER to its path. The HTML report was still written.');
    e.code = 'SPARTANATLAS_NO_BROWSER';
    throw e;
  }
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--metrics-recording-only',
    '--no-pdf-header-footer', '--run-all-compositor-stages-before-draw', '--virtual-time-budget=10000',
    `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href,
  ];
  const r = spawnSync(browser, args, { encoding: 'utf8', timeout: 180000 });
  if (r.error || !existsSync(pdfPath) || statSync(pdfPath).size === 0) {
    throw new Error(`The browser (${browser}) did not write the PDF.${r.error ? ` ${r.error.message}` : ''}${r.stderr ? `\n${r.stderr.trim().split('\n').slice(-3).join('\n')}` : ''}`);
  }
  return { browser, pdfPath };
}
