// Removes date, location and device fields from an XMP packet while keeping
// everything else (e.g. Apple HDR gain-map flags, edit settings).

import { decodeUtf8, utf8Encoder } from './util.js';

const ANY_PREFIX = '(?:exif|tiff|exifEX|aux|drone-dji|Camera|MicrosoftPhoto)';
const NAMES = [
  `${ANY_PREFIX}:[\\w.-]+`,
  'xmp:(?:CreateDate|ModifyDate|MetadataDate|CreatorTool)',
  'xap:(?:CreateDate|ModifyDate|MetadataDate|CreatorTool)',
  'photoshop:(?:DateCreated|City|State|Country)',
  'Iptc4xmpCore:(?:Location|CountryCode)',
  'Iptc4xmpExt:(?:LocationCreated|LocationShown)',
  'xmpMM:History',
  'xmpDM:(?:shotDate|shotLocation)',
];
const NAME = `(?:${NAMES.join('|')})`;

const ATTR_RE = new RegExp(`\\s${NAME}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'g');
const SELF_CLOSING_RE = new RegExp(`<(${NAME})(?:\\s[^>]*)?/>`, 'g');
const ELEMENT_RE = new RegExp(`<(${NAME})(?:\\s[^>]*)?>[\\s\\S]*?</\\1\\s*>`, 'g');

export function sanitizeXmpString(xml) {
  let out = xml;
  let prev;
  do {
    prev = out;
    out = out.replace(ELEMENT_RE, '').replace(SELF_CLOSING_RE, '').replace(ATTR_RE, '');
  } while (out !== prev);
  return out;
}

export function sanitizeXmpBytes(u8) {
  return utf8Encoder.encode(sanitizeXmpString(decodeUtf8(u8)));
}
