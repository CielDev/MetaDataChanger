import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { detectFormat, readSummary, writeMetadata } from '../js/lib/metadata.js';
import { resolveDevice } from '../js/lib/presets.js';
import { parseExifDate, tzOffsetMinutes, wallToUtc } from '../js/lib/util.js';
import { sanitizeXmpString } from '../js/lib/xmp.js';
import { makeZip } from '../js/lib/zip.js';

const MADRID = { lat: 40.416775, lon: -3.70379, alt: 657 };
const DAY = 86400000;

async function load(name) {
  const buf = await readFile(new URL(`./fixtures/${name}`, import.meta.url));
  return new File([buf], name, { lastModified: Date.UTC(2024, 4, 10, 12, 0, 0) });
}

async function roundTrip(name, expectFormat) {
  const file = await load(name);
  const format = await detectFormat(file);
  assert.equal(format, expectFormat);
  const before = await readSummary(file, format);
  const baseWall = before.date?.wall ?? Date.UTC(2024, 4, 10, 14, 0, 0);
  const wall = baseWall - 2 * DAY;
  const device = resolveDevice('iphone12', 'Apple', 'iPhone 12', 2023);
  const out = await writeMetadata(file, format, { wall, tz: 'Europe/Madrid', location: MADRID, device, strip: true, subsec: 123 });
  const after = await readSummary(out.blob, format);
  const bytes = new Uint8Array(await out.blob.arrayBuffer());
  const text = new TextDecoder('latin1').decode(bytes);
  return { file, before, after, out, bytes, text, wall };
}

function checkCommon(r) {
  assert.equal(r.after.date.wall, r.wall, 'date is 2 days earlier');
  assert.ok(Math.abs(r.after.lat - MADRID.lat) < 1e-3, 'latitude is Madrid');
  assert.ok(Math.abs(r.after.lon - MADRID.lon) < 1e-3, 'longitude is Madrid');
  assert.equal(r.after.make, 'Apple');
  assert.equal(r.after.model, 'iPhone 12');
}

for (const [name, fmt] of [
  ['photo.jpg', 'jpeg'],
  ['photo.png', 'png'],
  ['photo.webp', 'webp'],
  ['photo.avif', 'heif'],
]) {
  test(`${name}: date -2 days, Madrid, iPhone 12, old XMP cleaned`, async () => {
    const r = await roundTrip(name, fmt);
    assert.equal(r.before.make, 'Canon');
    assert.equal(r.before.date.wall, parseExifDate('2023:06:15 12:30:00'));
    checkCommon(r);
    assert.equal(r.after.date.offset, 120, 'Madrid summer time');
    assert.equal(r.after.orientation, 6, 'orientation is preserved');
    assert.ok(!r.text.includes('OldCity'), 'old XMP city removed');
    assert.ok(!r.text.includes('Canon'), 'old make removed');
    assert.ok(r.text.includes('Keeper'), 'unrelated XMP kept');
  });
}

test('JPEG image data is untouched', async () => {
  const r = await roundTrip('photo.jpg', 'jpeg');
  const orig = new Uint8Array(await r.file.arrayBuffer());
  // Start of scan (FFDA) to end must be byte-identical.
  const sos = (u8) => {
    for (let i = 2; i < u8.length - 1; i++) if (u8[i] === 0xff && u8[i + 1] === 0xda) return i;
    return -1;
  };
  assert.deepEqual(r.bytes.subarray(sos(r.bytes)), orig.subarray(sos(orig)));
});

for (const name of ['video.mp4', 'video.mov', 'frag.mp4']) {
  test(`${name}: date, Madrid, iPhone 12`, async () => {
    const r = await roundTrip(name, 'mp4');
    checkCommon(r);
    assert.ok(!r.text.includes('OldCity'));
    assert.ok(!r.text.includes('Sony'));
  });
}

test('video.mov keeps its own original date as the base', async () => {
  const r = await roundTrip('video.mov', 'mp4');
  assert.equal(r.before.date.wall, parseExifDate('2022:02:02 10:00:00'));
  assert.equal(r.after.date.wall, parseExifDate('2022:01:31 10:00:00'));
});

test('time zone helpers', () => {
  const summer = Date.UTC(2024, 6, 1, 12);
  const winter = Date.UTC(2024, 0, 1, 12);
  assert.equal(tzOffsetMinutes(summer, 'Europe/Madrid'), 120);
  assert.equal(tzOffsetMinutes(winter, 'Europe/Madrid'), 60);
  assert.equal(wallToUtc(Date.UTC(2024, 6, 1, 14), 'Europe/Madrid'), summer);
});

test('XMP sanitizer removes dates/places/devices only', () => {
  const xml =
    '<rdf:Description xmp:CreateDate="2020-01-01" dc:format="image/jpeg" tiff:Make="Canon">' +
    '<photoshop:City>Paris</photoshop:City><exif:GPSLatitude>1,2N</exif:GPSLatitude>' +
    '<dc:creator><rdf:Seq><rdf:li>Me</rdf:li></rdf:Seq></dc:creator></rdf:Description>';
  const out = sanitizeXmpString(xml);
  assert.ok(!/2020|Canon|Paris|GPS/.test(out));
  assert.ok(out.includes('dc:format="image/jpeg"') && out.includes('<rdf:li>Me</rdf:li>'));
});

test('zip contains files', async () => {
  const zip = await makeZip([
    { name: 'a.jpg', blob: new Blob(['hello']), wall: Date.UTC(2024, 0, 1) },
    { name: 'a.jpg', blob: new Blob(['world']), wall: Date.UTC(2024, 0, 1) },
  ]);
  const text = new TextDecoder().decode(new Uint8Array(await zip.arrayBuffer()));
  assert.ok(text.includes('a.jpg') && text.includes('a (2).jpg') && text.includes('hello') && text.includes('world'));
});
