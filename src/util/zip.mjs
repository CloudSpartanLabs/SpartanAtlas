// Minimal read-only ZIP reader (stored and deflated entries) so a user can point
// SpartanAtlas at Microsoft's icon download without unpacking it first.

import { inflateRawSync } from 'node:zlib';

export function readZipEntries(buffer) {
  // Find the End Of Central Directory record (scan back over the optional comment).
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file (no end of central directory record).');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt ZIP central directory.');
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names: () => [...entries.keys()],
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const lp = e.localOffset;
      if (buffer.readUInt32LE(lp) !== 0x04034b50) throw new Error(`Corrupt ZIP entry ${name}.`);
      const start = lp + 30 + buffer.readUInt16LE(lp + 26) + buffer.readUInt16LE(lp + 28);
      const data = buffer.subarray(start, start + e.compressedSize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return inflateRawSync(data);
      throw new Error(`Unsupported ZIP compression method ${e.method} for ${name}.`);
    },
  };
}
