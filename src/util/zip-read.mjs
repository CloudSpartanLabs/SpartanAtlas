// A ZIP reader for archives that come from somewhere else (a snapshot export that
// was copied, mailed or downloaded). It never writes a file: it returns names and
// bytes, and the caller decides where each one goes. It refuses anything that is
// not a plain, small, unambiguous archive:
//
//   names        no absolute path, drive letter, "..", ".", empty segment, backslash,
//                control character, or name that differs from another only by case
//   entry kinds  no symbolic link or other special file, no encrypted entry, no
//                compression method other than stored (0) and deflate (8)
//   sizes        a cap on the number of entries, on each entry's uncompressed size
//                and on the total; inflation stops at the declared size, so a
//                "zip bomb" that lies about its size is refused, not expanded
//   structure    no ZIP64, no multi-disk archive, entries inside the file and not
//                overlapping, local header name equal to the directory name, CRC-32
//                and length checked after reading
//
// src/util/zip.mjs is the older, trusting reader used for the icon package the
// user points at; this one is for input that must be treated as hostile.

import { inflateRawSync } from 'node:zlib';
import { crc32 } from './zip-write.mjs';

export const ZIP_LIMITS = {
  maxEntries: 10_000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
};

export class ZipRejected extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipRejected';
    this.code = 'SPARTANATLAS_ZIP_REJECTED';
  }
}
const reject = (message) => { throw new ZipRejected(message); };

/** The reason a name inside an archive is not acceptable, or null when it is. */
export function unsafeEntryName(name) {
  if (typeof name !== 'string' || !name) return 'an entry has no name';
  if (name.includes('\uFFFD')) return 'a name is not valid UTF-8';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'a name contains a control character';
  if (name.includes('\\')) return 'a name contains a backslash';
  if (name.startsWith('/')) return 'a name is an absolute path';
  if (/^[A-Za-z]:/.test(name)) return 'a name starts with a drive letter';
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.includes('..')) return 'a name contains ".."';
  if (parts.includes('.')) return 'a name contains "."';
  if (parts.includes('')) return 'a name has an empty path segment';
  return null;
}

const show = (name) => JSON.stringify(String(name).slice(0, 80));

/**
 * Read every file entry of a ZIP archive held in memory.
 * @param {Buffer} buffer
 * @param {{ maxEntries?: number, maxEntryBytes?: number, maxTotalBytes?: number, allow?: (name: string) => boolean }} [options]
 *   `allow` is asked for every file name; a name it refuses rejects the whole archive.
 * @returns {{ name: string, data: Buffer }[]} in directory order. Directory entries are left out.
 * @throws {ZipRejected} with a sentence that says what was wrong. Nothing is returned for a rejected archive.
 */
export function readZipSafe(buffer, options = {}) {
  const { maxEntries, maxEntryBytes, maxTotalBytes } = { ...ZIP_LIMITS, ...options };
  if (!Buffer.isBuffer(buffer)) reject('The archive must be given as a Buffer.');
  if (buffer.length < 22) reject('Not a ZIP file (too short).');

  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) reject('Not a ZIP file (no end of central directory record).');
  if (eocd >= 20 && buffer.readUInt32LE(eocd - 20) === 0x07064b50) reject('ZIP64 archives are not supported.');
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) reject('Multi-disk ZIP archives are not supported.');
  const count = buffer.readUInt16LE(eocd + 10);
  if (count !== buffer.readUInt16LE(eocd + 8)) reject('Multi-disk ZIP archives are not supported.');
  const dirSize = buffer.readUInt32LE(eocd + 12);
  const dirStart = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) reject('ZIP64 archives are not supported.');
  if (count > maxEntries) reject(`The archive lists ${count} entries; at most ${maxEntries} are accepted.`);
  if (dirStart + dirSize > eocd) reject('Corrupt ZIP file (the central directory is outside the file).');

  // Pass 1: the directory. Everything is checked before a single byte is inflated.
  const entries = [];
  const seen = new Set();
  let total = 0;
  let p = dirStart;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buffer.readUInt32LE(p) !== 0x02014b50) reject('Corrupt ZIP central directory.');
    const madeBy = buffer.readUInt16LE(p + 4);
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const disk = buffer.readUInt16LE(p + 34);
    const external = buffer.readUInt32LE(p + 38);
    const localOffset = buffer.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > eocd) reject('Corrupt ZIP central directory.');
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    const bad = unsafeEntryName(name);
    if (bad) reject(`The archive was refused: ${bad} (${show(name)}).`);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) reject('ZIP64 archives are not supported.');
    if (disk !== 0) reject('Multi-disk ZIP archives are not supported.');
    if (flags & 0x0001) reject(`The archive was refused: ${show(name)} is encrypted.`);
    // Unix file type, when the archive was made on a Unix-like system: only regular
    // files and directories are accepted. A symbolic link is the usual way to write
    // outside the folder an archive is unpacked in.
    const type = (madeBy >> 8) === 3 ? (external >>> 16) & 0o170000 : 0;
    if (type === 0o120000) reject(`The archive was refused: ${show(name)} is a symbolic link.`);
    if (type !== 0 && type !== 0o100000 && type !== 0o040000) reject(`The archive was refused: ${show(name)} is not a regular file.`);
    const key = name.replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) reject(`The archive was refused: the name ${show(name)} appears more than once.`);
    seen.add(key);
    const isDirectory = name.endsWith('/') || type === 0o040000 || (external & 0x10) !== 0;
    if (isDirectory) {
      if (size !== 0 || compressedSize !== 0) reject(`The archive was refused: the folder entry ${show(name)} carries data.`);
      continue;
    }
    if (method !== 0 && method !== 8) reject(`The archive was refused: ${show(name)} uses compression method ${method}; only stored and deflate are read.`);
    if (method === 0 && size !== compressedSize) reject(`Corrupt ZIP entry ${show(name)} (stored sizes disagree).`);
    if (size > maxEntryBytes) reject(`The archive was refused: ${show(name)} would unpack to ${size} bytes; at most ${maxEntryBytes} per entry are accepted.`);
    total += size;
    if (total > maxTotalBytes) reject(`The archive was refused: it would unpack to more than ${maxTotalBytes} bytes in total.`);
    if (typeof options.allow === 'function' && !options.allow(name)) reject(`The archive was refused: ${show(name)} is not a file this import expects.`);
    entries.push({ name, method, crc, compressedSize, size, localOffset });
  }
  if (p !== dirStart + dirSize) reject('Corrupt ZIP central directory (its size is wrong).');

  // Pass 2: where each entry's bytes are. They must lie before the directory and
  // must not share bytes with another entry.
  for (const e of entries) {
    const lp = e.localOffset;
    if (lp + 30 > dirStart || buffer.readUInt32LE(lp) !== 0x04034b50) reject(`Corrupt ZIP entry ${show(e.name)}.`);
    const nameLen = buffer.readUInt16LE(lp + 26);
    const extraLen = buffer.readUInt16LE(lp + 28);
    e.start = lp + 30 + nameLen + extraLen;
    e.end = e.start + e.compressedSize;
    if (e.end > dirStart) reject(`Corrupt ZIP entry ${show(e.name)} (its data is outside the file).`);
    if (buffer.toString('utf8', lp + 30, lp + 30 + nameLen) !== e.name) reject(`The archive was refused: ${show(e.name)} has a different name in its own header.`);
    if (buffer.readUInt16LE(lp + 8) !== e.method) reject(`Corrupt ZIP entry ${show(e.name)} (compression methods disagree).`);
  }
  const byOffset = entries.slice().sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 1; i < byOffset.length; i++) {
    if (byOffset[i].localOffset < byOffset[i - 1].end) reject(`The archive was refused: ${show(byOffset[i].name)} overlaps another entry.`);
  }

  // Pass 3: the bytes.
  const out = [];
  for (const e of entries) {
    const raw = buffer.subarray(e.start, e.end);
    let data;
    if (e.method === 0) data = Buffer.from(raw);
    else {
      try {
        // Never produce more than the size the directory declared (already under the cap).
        data = e.size === 0 && raw.length === 0 ? Buffer.alloc(0) : inflateRawSync(raw, { maxOutputLength: Math.max(e.size, 1) });
      } catch (err) {
        if (err?.code === 'ERR_BUFFER_TOO_LARGE') reject(`The archive was refused: ${show(e.name)} unpacks to more than the ${e.size} bytes it declares.`);
        reject(`Corrupt ZIP entry ${show(e.name)}: ${err.message}`);
      }
    }
    if (data.length !== e.size) reject(`Corrupt ZIP entry ${show(e.name)} (expected ${e.size} bytes, got ${data.length}).`);
    if (crc32(data) !== e.crc) reject(`Corrupt ZIP entry ${show(e.name)} (checksum mismatch).`);
    out.push({ name: e.name, data });
  }
  return out;
}
