// Platform behaviour that can be checked on any OS: browser discovery per platform,
// `where` output parsing, the temporary browser profile, the PowerShell launcher,
// and (when a browser is installed) a real PDF print from a folder with spaces.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserCandidates, firstPathLine, findBrowser, printArgs, printToPdf, makeProfileDir, removeProfileDir } from '../src/report/pdf.mjs';
import { installHint, missingPwshMessage } from '../scripts/pwsh.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const isWindows = process.platform === 'win32';

test('Windows: Edge first, then Chrome in Program Files, Program Files (x86) and LocalAppData', () => {
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\Ada Lovelace\\AppData\\Local' };
  const c = browserCandidates('win32', env, 'C:\\Users\\Ada Lovelace');
  assert.equal(c[0], 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.ok(c.includes('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'));
  for (const root of ['C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\Users\\Ada Lovelace\\AppData\\Local']) {
    assert.ok(c.includes(`${root}\\Google\\Chrome\\Application\\chrome.exe`), root);
  }
  assert.ok(c.includes('C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'));
  assert.ok(c.indexOf('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe') < c.indexOf('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'));
  assert.deepEqual(c.slice(-2), ['msedge', 'chrome'], 'falls back to PATH');
});

test('Windows: environment names are matched without regard to case, with defaults when unset', () => {
  const c = browserCandidates('win32', { PROGRAMFILES: 'D:\\Apps', 'PROGRAMFILES(X86)': 'D:\\Apps86', localappdata: 'D:\\Local' });
  assert.ok(c.includes('D:\\Apps\\Google\\Chrome\\Application\\chrome.exe'));
  assert.ok(c.includes('D:\\Apps86\\Microsoft\\Edge\\Application\\msedge.exe'));
  assert.ok(c.includes('D:\\Local\\Google\\Chrome\\Application\\chrome.exe'));
  const d = browserCandidates('win32', { USERPROFILE: 'C:\\Users\\x' });
  assert.equal(d[0], 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.ok(d.includes('C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'));
});

test('macOS: Chrome, Edge, Chromium and Brave in /Applications and ~/Applications', () => {
  const c = browserCandidates('darwin', {}, '/Users/ada');
  assert.equal(c[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  for (const app of ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Chromium.app/Contents/MacOS/Chromium', 'Brave Browser.app/Contents/MacOS/Brave Browser']) {
    assert.ok(c.includes(`/Applications/${app}`), app);
    assert.ok(c.includes(`/Users/ada/Applications/${app}`), `~/${app}`);
  }
});

test('Linux: packaged browsers on PATH first, snap packages last', () => {
  const c = browserCandidates('linux', {}, '/home/ada');
  assert.deepEqual(c.slice(0, 4), ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']);
  assert.ok(c.includes('microsoft-edge'));
  assert.ok(c.includes('/snap/bin/chromium'));
  assert.ok(c.indexOf('/snap/bin/chromium') > c.indexOf('/usr/bin/chromium'));
  assert.deepEqual(browserCandidates('freebsd', {}, '/home/ada'), c, 'other Unix systems use the Linux list');
});

test('`where` output: first path, with CRLF line endings and several matches', () => {
  assert.equal(firstPathLine('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\r\nC:\\Other\\chrome.exe\r\n'), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(firstPathLine('\r\n  /usr/bin/chromium  \n'), '/usr/bin/chromium');
  assert.equal(firstPathLine(''), null);
  assert.equal(firstPathLine(undefined), null);
});

test('SPARTANATLAS_BROWSER that does not exist means no browser, not a different one', () => {
  assert.equal(findBrowser(process.platform, { SPARTANATLAS_BROWSER: join(tmpdir(), 'spartanatlas-no-such-browser') }), null);
});

test('print arguments use a separate profile and a file URL that survives spaces', () => {
  const html = join(tmpdir(), 'folder with spaces', 'report #1.html');
  const args = printArgs(html, join(tmpdir(), 'out.pdf'), join(tmpdir(), 'profile'));
  assert.ok(args.includes(`--user-data-dir=${join(tmpdir(), 'profile')}`));
  assert.ok(args.includes('--headless=new'));
  const url = args.at(-1);
  assert.match(url, /^file:\/\//);
  assert.match(url, /folder%20with%20spaces\/report%20%231\.html$/);
  assert.equal(fileURLToPath(url), html);
});

test('the temporary profile folder is created empty and removed', () => {
  const dir = makeProfileDir();
  assert.match(dir, /spartanatlas-browser-/);
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(join(dir, 'Local State'), '{}');
  assert.equal(removeProfileDir(dir), true);
  assert.equal(existsSync(dir), false);
  assert.equal(removeProfileDir(dir), true, 'removing twice is harmless');
});

// A stand-in browser: a shell script that runs Node with a small program. Windows
// cannot start a script directly without a shell, so these run on Linux and macOS.
function fakeBrowser(dir, body) {
  const js = join(dir, 'fake-browser.mjs');
  writeFileSync(js, `const arg = (n) => (process.argv.find((a) => a.startsWith('--' + n + '=')) ?? '').slice(n.length + 3);
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const profile = arg('user-data-dir'), pdf = arg('print-to-pdf');
writeFileSync(join(profile, 'Local State'), '{}');
writeFileSync(${JSON.stringify(join(dir, 'profile.txt'))}, profile);
${body}
`);
  const sh = join(dir, 'browser with space');
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
  return sh;
}

test('printing uses a temporary profile and removes it afterwards', { skip: isWindows && 'needs a POSIX shell for the stand-in browser' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas platform '));
  try {
    const browser = fakeBrowser(dir, "writeFileSync(pdf, '%PDF-1.4 fake');");
    const html = join(dir, 'report.html');
    writeFileSync(html, '<p>x</p>');
    const pdf = join(dir, 'out dir report.pdf');
    assert.deepEqual(printToPdf(html, pdf, { browser }), { browser, pdfPath: pdf });
    assert.equal(readFileSync(pdf, 'utf8'), '%PDF-1.4 fake');
    const profile = readFileSync(join(dir, 'profile.txt'), 'utf8');
    assert.match(profile, /spartanatlas-browser-/);
    assert.equal(existsSync(profile), false, 'profile folder removed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a browser that writes nothing fails clearly, and an older PDF is not reported as new', { skip: isWindows && 'needs a POSIX shell for the stand-in browser' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-platform-'));
  try {
    const browser = fakeBrowser(dir, "console.error('Cannot open display'); process.exit(3);");
    const html = join(dir, 'report.html');
    writeFileSync(html, '<p>x</p>');
    const pdf = join(dir, 'report.pdf');
    writeFileSync(pdf, '%PDF old');
    assert.throws(() => printToPdf(html, pdf, { browser }), (e) => e.code === 'SPARTANATLAS_PDF_FAILED' && /Exit code 3/.test(e.message) && /Cannot open display/.test(e.message));
    assert.equal(existsSync(pdf), false);
    assert.equal(existsSync(readFileSync(join(dir, 'profile.txt'), 'utf8')), false, 'profile folder removed after a failure');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a browser that hangs is stopped at the time limit', { skip: isWindows && 'needs a POSIX shell for the stand-in browser' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-platform-'));
  try {
    const browser = fakeBrowser(dir, 'setTimeout(() => {}, 60000);');
    const html = join(dir, 'report.html');
    writeFileSync(html, '<p>x</p>');
    assert.throws(() => printToPdf(html, join(dir, 'report.pdf'), { browser, timeoutMs: 1500 }), (e) => e.code === 'SPARTANATLAS_PDF_TIMEOUT' && /within 2 seconds/.test(e.message));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const realBrowser = findBrowser();
test('a real browser prints a page from a folder with spaces', { skip: !realBrowser && 'no Chrome, Edge or Chromium installed', timeout: 200000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas print '));
  try {
    const html = join(dir, 'details page.html');
    writeFileSync(html, '<!doctype html><meta charset="utf-8"><title>t</title><h1>SpartanAtlas</h1>');
    const pdf = join(dir, 'details page.pdf');
    printToPdf(html, pdf, { browser: realBrowser });
    assert.equal(readFileSync(pdf).subarray(0, 5).toString('latin1'), '%PDF-');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('PowerShell install hints name each OS installer', () => {
  assert.match(installHint('win32'), /winget install --id Microsoft\.PowerShell/);
  assert.match(installHint('win32'), /powershell\.exe, is not enough/);
  assert.match(installHint('darwin'), /brew install --cask powershell/);
  assert.match(installHint('linux'), /installing-powershell-on-linux/);
  const m = missingPwshMessage('pwsh', 'darwin', Object.assign(new Error('spawn pwsh ENOENT'), { code: 'ENOENT' }));
  assert.match(m, /^SpartanAtlas: could not start PowerShell 7 as "pwsh" \(not found\)\./);
  assert.match(m, /SPARTANATLAS_PWSH/);
});

test('npm run signin/discover/test:pwsh: a missing pwsh exits 127 with the install hint', () => {
  const r = spawnSync(process.execPath, ['scripts/pwsh.mjs', '-NoProfile', '-File', 'x.ps1'], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, SPARTANATLAS_PWSH: join(tmpdir(), 'spartanatlas-no-such-pwsh') },
  });
  assert.equal(r.status, 127);
  assert.match(r.stderr, /could not start PowerShell 7 as ".*spartanatlas-no-such-pwsh" \(not found\)/);
  assert.ok(r.stderr.includes(installHint(process.platform).split('\n')[0]));
});

test('the PowerShell launcher passes arguments and the exit code through, and names this Node', () => {
  // Node stands in for pwsh here, so this runs the same on every OS.
  const env = { ...process.env, SPARTANATLAS_PWSH: process.execPath };
  const code = spawnSync(process.execPath, ['scripts/pwsh.mjs', '-e', 'process.exit(Number(process.argv[1]))', '7'], { cwd: ROOT, env });
  assert.equal(code.status, 7);
  const args = spawnSync(process.execPath, ['scripts/pwsh.mjs', '-e', 'process.stdout.write(JSON.stringify([process.argv.slice(1), process.env.SPARTANATLAS_NODE]))', '--', '-Full', '-ResourceGroupName', 'rg app (1)'], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(args.status, 0, args.stderr);
  assert.deepEqual(JSON.parse(args.stdout), [['-Full', '-ResourceGroupName', 'rg app (1)'], process.execPath]);
});

test('the quick-start installers download this repository and ask before installing anything', async () => {
  const sh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  const ps = readFileSync(new URL('../install.ps1', import.meta.url), 'utf8');
  for (const text of [sh, ps]) {
    assert.match(text, /https:\/\/github\.com\/CloudSpartanLabs\/SpartanAtlas\.git/);
    assert.match(text, /SPARTANATLAS_YES/);
    assert.ok(!/[^\x00-\x7F]/.test(text), 'installers are plain ASCII');
  }
  assert.match(ps, /npm\.cmd/, 'Windows uses npm.cmd, which the execution policy does not block');
  for (const text of [sh, ps]) {
    assert.match(text, /run icons:azure -- --accept-microsoft-icon-terms/, 'installers fetch the official icons');
    assert.doesNotMatch(text, /run demo\s*(\||;|$|\n)/m, 'installers print how to run the demo but do not run it');
  }
  assert.match(ps, /winget install/);
  assert.match(sh, /<\/dev\/tty/, 'questions read from the terminal, since the script arrives on stdin');
  if (process.platform !== 'win32') {
    const r = spawnSync('bash', ['-n', fileURLToPath(new URL('../install.sh', import.meta.url))]);
    assert.equal(r.status, 0, String(r.stderr));
  }
});
