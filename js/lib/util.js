// Shared byte, time and formatting helpers. No DOM access here so the
// library can be tested in Node as well as used in the browser.

export const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export function latin1(u8, start, end) {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(u8[i]);
  return s;
}

export function decodeUtf8(u8) {
  return utf8Decoder.decode(u8);
}

export function fourCC(u8, off) {
  return latin1(u8, off, off + 4);
}

/** Encode a 4-character code byte-for-byte (supports "©xyz" style codes). */
export function fourCCBytes(code) {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = code.charCodeAt(i) & 0xff;
  return out;
}

export function startsWithBytes(u8, off, str) {
  if (off + str.length > u8.length) return false;
  for (let i = 0; i < str.length; i++) {
    if (u8[off + i] !== (str.charCodeAt(i) & 0xff)) return false;
  }
  return true;
}

export function concatBytes(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u16(u8, o) {
  return (u8[o] << 8) | u8[o + 1];
}
export function u32(u8, o) {
  return ((u8[o] << 24) >>> 0) + ((u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]);
}
export function u64(u8, o) {
  return u32(u8, o) * 0x100000000 + u32(u8, o + 4);
}
export function readUIntN(u8, o, bytes) {
  if (bytes === 0) return 0;
  if (bytes === 2) return u16(u8, o);
  if (bytes === 4) return u32(u8, o);
  if (bytes === 8) return u64(u8, o);
  throw new Error(`Tamaño de entero no compatible: ${bytes}`);
}

export function be16(n) {
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
}
export function be32(n) {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}
export function be64(n) {
  const hi = Math.floor(n / 0x100000000);
  const lo = n - hi * 0x100000000;
  return concatBytes([be32(hi), be32(lo)]);
}
export function beN(n, bytes) {
  if (bytes === 0) return new Uint8Array(0);
  if (bytes === 2) return be16(n);
  if (bytes === 4) return be32(n);
  if (bytes === 8) return be64(n);
  throw new Error(`Tamaño de entero no compatible: ${bytes}`);
}
export function setU32(u8, o, n) {
  u8[o] = (n >>> 24) & 0xff;
  u8[o + 1] = (n >>> 16) & 0xff;
  u8[o + 2] = (n >>> 8) & 0xff;
  u8[o + 3] = n & 0xff;
}
export function setU64(u8, o, n) {
  const hi = Math.floor(n / 0x100000000);
  setU32(u8, o, hi);
  setU32(u8, o + 4, n - hi * 0x100000000);
}

export async function readRange(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

export async function readAll(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE). Pass the previous result as `crc` to continue a stream. */
export function crc32(u8, crc = 0) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Time handling.
// A "wall" time is a millisecond number whose UTC fields hold a local
// clock reading (e.g. what EXIF DateTimeOriginal stores). A "utc" time is a
// real instant.

const dtfCache = new Map();
function formatterFor(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

/** Offset of `tz` from UTC in minutes at the given instant. */
export function tzOffsetMinutes(utcMs, tz) {
  if (!tz || tz === 'UTC') return 0;
  let parts;
  try {
    parts = formatterFor(tz).formatToParts(new Date(utcMs));
  } catch {
    return 0;
  }
  const v = {};
  for (const p of parts) if (p.type !== 'literal') v[p.type] = parseInt(p.value, 10);
  const hour = v.hour === 24 ? 0 : v.hour;
  const asUtc = Date.UTC(v.year, v.month - 1, v.day, hour, v.minute, v.second);
  const base = Math.floor(utcMs / 1000) * 1000;
  return Math.round((asUtc - base) / 60000);
}

export function utcToWall(utcMs, tz) {
  return utcMs + tzOffsetMinutes(utcMs, tz) * 60000;
}

export function wallToUtc(wallMs, tz) {
  const off1 = tzOffsetMinutes(wallMs, tz);
  let utc = wallMs - off1 * 60000;
  const off2 = tzOffsetMinutes(utc, tz);
  if (off2 !== off1) utc = wallMs - off2 * 60000;
  return utc;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function wallFields(wall) {
  const d = new Date(wall);
  return {
    y: d.getUTCFullYear(),
    mo: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    s: d.getUTCSeconds(),
  };
}

/** "YYYY:MM:DD HH:MM:SS" */
export function exifDateString(wall) {
  const f = wallFields(wall);
  return `${pad(f.y, 4)}:${pad(f.mo)}:${pad(f.d)} ${pad(f.h)}:${pad(f.mi)}:${pad(f.s)}`;
}

/** "YYYY-MM-DDTHH:MM:SS" (value format of <input type="datetime-local">) */
export function isoLocalString(wall) {
  const f = wallFields(wall);
  return `${pad(f.y, 4)}-${pad(f.mo)}-${pad(f.d)}T${pad(f.h)}:${pad(f.mi)}:${pad(f.s)}`;
}

export function offsetString(minutes, colon = true) {
  const sign = minutes < 0 ? '-' : '+';
  const a = Math.abs(minutes);
  return `${sign}${pad(Math.floor(a / 60))}${colon ? ':' : ''}${pad(a % 60)}`;
}

/** Parses "YYYY:MM:DD HH:MM:SS" (also accepts '-' and 'T'). Returns wall ms or null. */
export function parseExifDate(str) {
  if (typeof str !== 'string') return null;
  const m = /^\s*(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(str);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => parseInt(x || '0', 10));
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  return Date.UTC(y, mo - 1, d, h, mi, Math.min(s, 59));
}

/** Parses "+02:00" / "-0530" / "Z". Returns minutes or null. */
export function parseOffset(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(s);
  if (!m) return null;
  const v = parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
  return m[1] === '-' ? -v : v;
}

/** Parses an ISO 8601 string like 2024-05-10T14:23:11+0200 into { wall, offset }. */
export function parseIsoWithOffset(str) {
  if (typeof str !== 'string') return null;
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?/.exec(str);
  if (!m) return null;
  const wall = parseExifDate(`${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`);
  if (wall == null) return null;
  return { wall, offset: m[7] ? parseOffset(m[7]) : null };
}

/** Parses the value of an <input type="datetime-local">. */
export function parseLocalInput(str) {
  if (!str) return null;
  return parseExifDate(str.replace('T', ' '));
}

// ---------------------------------------------------------------------------
// Coordinates

export function iso6709(lat, lon, alt) {
  const f = (v, intDigits, dec) => {
    const sign = v < 0 ? '-' : '+';
    const [i, d] = Math.abs(v).toFixed(dec).split('.');
    return `${sign}${i.padStart(intDigits, '0')}.${d}`;
  };
  let s = f(lat, 2, 4) + f(lon, 3, 4);
  if (alt != null && Number.isFinite(alt)) s += (alt < 0 ? '-' : '+') + Math.abs(alt).toFixed(3);
  return `${s}/`;
}

export function parseIso6709(str) {
  if (typeof str !== 'string') return null;
  const m = /^\s*([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/.exec(str);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lon = parseFloat(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, alt: m[3] ? parseFloat(m[3]) : null };
}

/** Deterministic pseudo-random numbers in [0,1) from a string seed. */
export function seededRandom(seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
