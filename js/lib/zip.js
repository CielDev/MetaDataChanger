// Tiny "store" (no compression) ZIP writer. Photos and videos are already
// compressed, so storing is fast and keeps memory use low.

import { crc32, utf8Encoder } from './util.js';

const CHUNK = 4 * 1024 * 1024;

async function blobCrc(blob) {
  let crc = 0;
  for (let p = 0; p < blob.size; p += CHUNK) {
    crc = crc32(new Uint8Array(await blob.slice(p, p + CHUNK).arrayBuffer()), crc);
  }
  return crc;
}

function dosDateTime(wall) {
  const d = new Date(wall);
  const y = Math.max(1980, d.getUTCFullYear());
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  const date = ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

function uniqueNames(entries) {
  const used = new Set();
  return entries.map((e) => {
    let name = e.name.replace(/[\\/:*?"<>|]/g, '_') || 'file';
    if (used.has(name.toLowerCase())) {
      const i = name.lastIndexOf('.');
      const stem = i > 0 ? name.slice(0, i) : name;
      const ext = i > 0 ? name.slice(i) : '';
      let n = 2;
      while (used.has(`${stem} (${n})${ext}`.toLowerCase())) n++;
      name = `${stem} (${n})${ext}`;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * @param {Array<{name: string, blob: Blob, wall: number}>} entries
 * @param {(done:number,total:number)=>void} [onProgress]
 */
export async function makeZip(entries, onProgress) {
  const names = uniqueNames(entries);
  const parts = [];
  const central = [];
  let offset = 0;
  const total = entries.reduce((n, e) => n + e.blob.size, 0);
  if (total + entries.length * 200 > 0xfffffff0) throw new Error('Demasiado grande para un ZIP: descarga los archivos uno a uno');
  let done = 0;
  for (let i = 0; i < entries.length; i++) {
    const { blob, wall } = entries[i];
    const name = utf8Encoder.encode(names[i]);
    const crc = await blobCrc(blob);
    const { time, date } = dosDateTime(wall);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, blob);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, blob.size, true);
    c.setUint32(24, blob.size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + blob.size;
    done += blob.size;
    onProgress?.(done, total);
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
