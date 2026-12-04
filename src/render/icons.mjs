// Loads official provider icons from a local copy the user supplies (a ZIP as
// downloaded from the provider, or its extracted folder). Nothing is fetched here.

import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { readZipEntries } from '../util/zip.mjs';

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * Open an icon package. Returns { origin, sha256?, lookup(relPath) -> Buffer|null }.
 * relPath is matched as a suffix ("Icons/compute/x.svg" finds
 * "Azure_Public_Service_Icons/Icons/compute/x.svg"), so either the ZIP or any
 * extraction level works.
 */
export function openIconPackage(path) {
  if (!path || !existsSync(path)) return null;
  const st = statSync(path);
  let names;
  let read;
  let sha256 = null;
  if (st.isDirectory()) {
    const files = walk(path).map((f) => relative(path, f).split(sep).join('/'));
    names = files;
    read = (name) => readFileSync(join(path, ...name.split('/')));
  } else {
    const buf = readFileSync(path);
    sha256 = createHash('sha256').update(buf).digest('hex');
    const zip = readZipEntries(buf);
    names = zip.names();
    read = (name) => zip.read(name);
  }
  const lowerNames = names.map((n) => n.toLowerCase());
  return {
    origin: path,
    sha256,
    lookup(relPath) {
      const want = '/' + relPath.toLowerCase();
      const idx = lowerNames.findIndex((n) => ('/' + n).endsWith(want));
      return idx < 0 ? null : read(names[idx]);
    },
  };
}
