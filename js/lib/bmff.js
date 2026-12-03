// ISO Base Media File Format (MP4 / MOV / HEIF) box helpers.

import { be32, be64, concatBytes, fourCC, fourCCBytes, readRange, u32, u64 } from './util.js';

/**
 * Parses boxes in u8[start, end). With lenient=true a malformed tail is
 * returned as `trailing` instead of throwing (QuickTime udta often ends with
 * a 4-byte zero terminator).
 */
export function parseBoxes(u8, start, end, lenient = false) {
  const boxes = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(u8, p);
    const type = fourCC(u8, p + 4);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = u64(u8, p + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < hdr || p + size > end) {
      if (lenient) break;
      throw new Error(`Archivo dañado (caja "${type}" no válida)`);
    }
    boxes.push({ type, start: p, end: p + size, dataStart: p + hdr });
    p += size;
  }
  if (p < end && !lenient) {
    // Some files have a few padding bytes at the end of a container.
    const rest = u8.subarray(p, end);
    if (rest.some((b) => b !== 0)) throw new Error('Archivo dañado (datos sobrantes en una caja)');
  }
  return { boxes, trailing: u8.subarray(p, end) };
}

export function findBox(boxes, type) {
  return boxes.find((b) => b.type === type) || null;
}

export function makeBox(type, ...payload) {
  const body = concatBytes(payload);
  const size = body.length + 8;
  if (size > 0xffffffff) {
    return concatBytes([be32(1), fourCCBytes(type), be64(size + 8), body]);
  }
  return concatBytes([be32(size), fourCCBytes(type), body]);
}

export function makeFullBox(type, version, flags, ...payload) {
  return makeBox(type, new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]), ...payload);
}

/** Scans the top-level boxes of a (possibly huge) Blob without reading it whole. */
export async function scanTopLevel(blob) {
  const boxes = [];
  const size = blob.size;
  let p = 0;
  while (p + 8 <= size) {
    const h = await readRange(blob, p, Math.min(p + 16, size));
    let bsize = u32(h, 0);
    const type = fourCC(h, 4);
    let hdr = 8;
    let sizeZero = false;
    if (bsize === 1) {
      if (h.length < 16) throw new Error('Archivo dañado (cabecera incompleta)');
      bsize = u64(h, 8);
      hdr = 16;
    } else if (bsize === 0) {
      bsize = size - p;
      sizeZero = true;
    }
    if (bsize < hdr) throw new Error(`Archivo dañado (caja principal "${type}" no válida)`);
    if (p + bsize > size) {
      // Truncated final box: treat as extending to EOF (common with interrupted recordings).
      bsize = size - p;
    }
    boxes.push({ type, start: p, end: p + bsize, hdr, sizeZero });
    p += bsize;
  }
  return { boxes, tailStart: p };
}

/** Builds an offset-remapping function from a list of moved segments. */
export function makeRemap(segments) {
  const segs = segments.slice().sort((a, b) => a.oldStart - b.oldStart);
  return (off) => {
    let lo = 0;
    let hi = segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segs[mid];
      if (off < s.oldStart) hi = mid - 1;
      else if (off >= s.oldEnd) lo = mid + 1;
      else return s.newStart + (off - s.oldStart);
    }
    return off;
  };
}
