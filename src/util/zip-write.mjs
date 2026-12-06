// Minimal ZIP writer (deflate, CRC-32, UTF-8 names) so SpartanAtlas can write an
// .xlsx workbook without any dependency. The matching reader is src/util/zip.mjs.
//
// Output is reproducible: unless an entry gives its own date, every entry carries
// the same fixed timestamp, so the same input always gives the same bytes.

import { deflateRawSync } from 'node:zlib';

const MAX_32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3, as used by ZIP) of a Buffer or string, as an unsigned integer. */
export function crc32(data) {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 1980-01-01 00:00:00, the earliest time a ZIP entry can carry.
const FIXED_TIME = 0;
const FIXED_DATE = (0 << 9) | (1 << 5) | 1;

function dosDateTime(date) {
  if (date === undefined || date === null) return { time: FIXED_TIME, date: FIXED_DATE };
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error('zipSync: an entry has an invalid date.');
  // UTC, so the same input gives the same file in every time zone.
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

function cleanName(name) {
  const text = String(name ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!text) throw new Error('zipSync: every entry needs a name.');
  if (text.split('/').includes('..')) throw new Error(`zipSync: entry name "${text}" must not contain "..".`);
  return text;
}

/**
 * Build a ZIP archive in memory.
 * @param {Array<{ name: string, data: Buffer|Uint8Array|string, date?: Date }>} entries
 * @returns {Buffer}
 */
export function zipSync(entries) {
  if (!Array.isArray(entries)) throw new Error('zipSync: entries must be an array.');
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`zipSync: ${entries.length} entries is more than the 65,535 a ZIP file without ZIP64 can hold.`);
  }
  const seen = new Set();
  const locals = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = cleanName(entry?.name);
    if (seen.has(name)) throw new Error(`zipSync: duplicate entry name "${name}".`);
    seen.add(name);
    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length > 0xffff) throw new Error(`zipSync: entry name "${name.slice(0, 40)}..." is too long.`);
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8')
      : Buffer.isBuffer(entry.data) ? entry.data
        : entry.data instanceof Uint8Array ? Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength)
          : null;
    if (!raw) throw new Error(`zipSync: entry "${name}" needs data (a Buffer or a string).`);
    if (raw.length > MAX_32) throw new Error(`zipSync: entry "${name}" is larger than 4 GiB, which needs ZIP64 (not supported).`);

    const deflated = raw.length ? deflateRawSync(raw, { level: 9 }) : raw;
    const store = raw.length === 0 || deflated.length >= raw.length;
    const body = store ? raw : deflated;
    const method = store ? 0 : 8;
    const crc = crc32(raw);
    const { time, date } = dosDateTime(entry.date);
    if (offset > MAX_32 || body.length > MAX_32) throw new Error('zipSync: the archive is larger than 4 GiB, which needs ZIP64 (not supported).');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);        // version needed: 2.0 (deflate)
    local.writeUInt16LE(0x0800, 6);    // flags: names are UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, body);

    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);         // version made by: 2.0, MS-DOS attributes
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(date, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt16LE(0, 30);         // extra
    head.writeUInt16LE(0, 32);         // comment
    head.writeUInt16LE(0, 34);         // disk number
    head.writeUInt16LE(0, 36);         // internal attributes
    head.writeUInt32LE(0, 38);         // external attributes
    head.writeUInt32LE(offset, 42);
    central.push(head, nameBytes);

    offset += 30 + nameBytes.length + body.length;
  }

  const centralSize = central.reduce((n, b) => n + b.length, 0);
  if (offset > MAX_32 || centralSize > MAX_32 || offset + centralSize > MAX_32) {
    throw new Error('zipSync: the archive is larger than 4 GiB, which needs ZIP64 (not supported).');
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...central, end]);
}
