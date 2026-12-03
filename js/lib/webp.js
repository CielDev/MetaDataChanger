// WebP: add/replace the EXIF chunk (converting simple files to extended VP8X).

import { readTiff } from './exif.js';
import { sanitizeXmpBytes } from './xmp.js';
import { fourCC, fourCCBytes, startsWithBytes } from './util.js';

const le32 = (u8, o) => (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0;
const le24 = (u8, o) => u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16);

export function isWebp(u8) {
  return u8.length > 16 && startsWithBytes(u8, 0, 'RIFF') && startsWithBytes(u8, 8, 'WEBP');
}

function parseChunks(u8) {
  if (!isWebp(u8)) throw new Error('No es un archivo WebP');
  const riffEnd = Math.min(u8.length, 8 + le32(u8, 4));
  const chunks = [];
  let pos = 12;
  while (pos + 8 <= riffEnd) {
    const type = fourCC(u8, pos);
    const size = le32(u8, pos + 4);
    const dataEnd = pos + 8 + size;
    if (dataEnd > u8.length) throw new Error('WebP dañado (bloque incompleto)');
    const end = Math.min(u8.length, dataEnd + (size & 1));
    chunks.push({ type, start: pos, dataStart: pos + 8, dataEnd, end });
    pos = end;
  }
  if (!chunks.length) throw new Error('WebP dañado (sin bloques)');
  return chunks;
}

function dims(u8, chunks) {
  for (const c of chunks) {
    const d = c.dataStart;
    if (c.type === 'VP8X' && c.dataEnd - d >= 10) return { width: 1 + le24(u8, d + 4), height: 1 + le24(u8, d + 7), alpha: false };
    if (c.type === 'VP8 ' && c.dataEnd - d >= 10) {
      return { width: (u8[d + 6] | (u8[d + 7] << 8)) & 0x3fff, height: (u8[d + 8] | (u8[d + 9] << 8)) & 0x3fff, alpha: false };
    }
    if (c.type === 'VP8L' && c.dataEnd - d >= 5) {
      const bits = le32(u8, d + 1);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: ((bits >>> 28) & 1) === 1 };
    }
  }
  return { width: 0, height: 0, alpha: false };
}

export function webpDimensions(u8) {
  const { width, height } = dims(u8, parseChunks(u8));
  return { width, height };
}

export function readWebpTiff(u8) {
  const c = parseChunks(u8).find((x) => x.type === 'EXIF');
  if (!c) return null;
  let data = u8.subarray(c.dataStart, c.dataEnd);
  if (startsWithBytes(data, 0, 'Exif\0')) data = data.subarray(6);
  return readTiff(data);
}

function chunk(type, data) {
  const pad = data.length & 1;
  const out = new Uint8Array(8 + data.length + pad);
  out.set(fourCCBytes(type), 0);
  const n = data.length;
  out.set([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff], 4);
  out.set(data, 8);
  return out;
}

export function writeWebp(u8, tiff, { strip = true } = {}) {
  const chunks = parseChunks(u8);
  const body = [];
  let vp8x = null;
  let xmp = null;
  for (const c of chunks) {
    if (c.type === 'VP8X') {
      vp8x = u8.slice(c.start, c.end);
      continue;
    }
    if (c.type === 'EXIF') continue;
    if (c.type === 'XMP ') {
      xmp = strip ? chunk('XMP ', sanitizeXmpBytes(u8.subarray(c.dataStart, c.dataEnd))) : u8.subarray(c.start, c.end);
      continue;
    }
    body.push(u8.subarray(c.start, c.end));
  }
  if (!vp8x) {
    const { width, height, alpha } = dims(u8, chunks);
    if (!width || !height) throw new Error('WebP dañado (tamaño desconocido)');
    const data = new Uint8Array(10);
    data[0] = alpha ? 0x10 : 0;
    const w = width - 1;
    const h = height - 1;
    data.set([w & 0xff, (w >>> 8) & 0xff, (w >>> 16) & 0xff, h & 0xff, (h >>> 8) & 0xff, (h >>> 16) & 0xff], 4);
    vp8x = chunk('VP8X', data);
  }
  vp8x[8] = (vp8x[8] | 0x08) & (xmp ? 0xff : ~0x04 & 0xff);
  const exifChunk = chunk('EXIF', tiff);
  const all = [vp8x, ...body, exifChunk];
  if (xmp) all.push(xmp);
  const total = all.reduce((n, p) => n + p.length, 0);
  const header = new Uint8Array(12);
  header.set(fourCCBytes('RIFF'), 0);
  const riff = total + 4;
  header.set([riff & 0xff, (riff >>> 8) & 0xff, (riff >>> 16) & 0xff, (riff >>> 24) & 0xff], 4);
  header.set(fourCCBytes('WEBP'), 8);
  return [header, ...all];
}
