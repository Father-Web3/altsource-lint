// Property list parsing (XML and binary "bplist00") with no dependencies.
//
// Dictionaries are returned as null-prototype objects so keys taken from an
// untrusted IPA (e.g. "__proto__") can never touch Object.prototype.

const MAX_DEPTH = 256;
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

export class PlistError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PlistError';
  }
}

/**
 * Parse a property list from a Buffer (binary or XML) or string (XML).
 * @param {Buffer|Uint8Array|string} input
 * @returns {any}
 */
export function parsePlist(input) {
  if (typeof input !== 'string') {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (buf.length >= 8 && buf.toString('latin1', 0, 8) === 'bplist00') {
      return parseBinaryPlist(buf);
    }
    input = decodeText(buf);
  }
  return parseXmlPlist(input);
}

function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.toString('utf16le', 2);
  }
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

// ---------------------------------------------------------------------------
// Binary plist
// ---------------------------------------------------------------------------

/**
 * @param {Buffer} buf
 */
export function parseBinaryPlist(buf) {
  if (buf.length < 8 + 32) throw new PlistError('Binary plist is too short');
  const trailer = buf.length - 32;
  const offsetSize = buf[trailer + 6];
  const refSize = buf[trailer + 7];
  const numObjects = toSafeNumber(buf.readBigUInt64BE(trailer + 8));
  const topObject = toSafeNumber(buf.readBigUInt64BE(trailer + 16));
  const tableOffset = toSafeNumber(buf.readBigUInt64BE(trailer + 24));

  if (![1, 2, 4, 8].includes(offsetSize) || ![1, 2, 4, 8].includes(refSize)) {
    throw new PlistError('Binary plist has an invalid trailer');
  }
  if (tableOffset + numObjects * offsetSize > trailer || topObject >= numObjects) {
    throw new PlistError('Binary plist offset table is out of bounds');
  }

  const readUInt = (pos, size) => {
    if (pos < 0 || pos + size > buf.length) throw new PlistError('Binary plist read out of bounds');
    switch (size) {
      case 1: return buf[pos];
      case 2: return buf.readUInt16BE(pos);
      case 4: return buf.readUInt32BE(pos);
      case 8: return toSafeNumber(buf.readBigUInt64BE(pos));
      default: throw new PlistError(`Unsupported integer size ${size}`);
    }
  };

  const objectOffset = (ref) => {
    if (ref >= numObjects) throw new PlistError('Binary plist object reference is out of range');
    return readUInt(tableOffset + ref * offsetSize, offsetSize);
  };

  // Returns [count, positionAfterCount]
  const readCount = (pos, low) => {
    if (low !== 0x0f) return [low, pos + 1];
    const marker = buf[pos + 1];
    if ((marker & 0xf0) !== 0x10) throw new PlistError('Binary plist has a malformed length');
    const size = 1 << (marker & 0x0f);
    return [readUInt(pos + 2, size), pos + 2 + size];
  };

  const stack = new Set();

  const parseObject = (ref, depth) => {
    if (depth > MAX_DEPTH) throw new PlistError('Binary plist is nested too deeply');
    if (stack.has(ref)) throw new PlistError('Binary plist contains a reference cycle');
    const pos = objectOffset(ref);
    if (pos >= trailer) throw new PlistError('Binary plist object offset is out of bounds');
    const marker = buf[pos];
    const high = marker >> 4;
    const low = marker & 0x0f;

    switch (high) {
      case 0x0:
        if (marker === 0x00) return null;
        if (marker === 0x08) return false;
        if (marker === 0x09) return true;
        throw new PlistError(`Unsupported binary plist marker 0x${marker.toString(16)}`);
      case 0x1: {
        const size = 1 << low;
        if (pos + 1 + size > buf.length) throw new PlistError('Binary plist integer out of bounds');
        if (size === 1) return buf[pos + 1];
        if (size === 2) return buf.readUInt16BE(pos + 1);
        if (size === 4) return buf.readUInt32BE(pos + 1);
        if (size === 8) return toNumberOrBigInt(buf.readBigInt64BE(pos + 1));
        if (size === 16) return toNumberOrBigInt(buf.readBigInt64BE(pos + 9));
        throw new PlistError(`Unsupported integer size ${size}`);
      }
      case 0x2: {
        const size = 1 << low;
        if (pos + 1 + size > buf.length) throw new PlistError('Binary plist real out of bounds');
        if (size === 4) return buf.readFloatBE(pos + 1);
        if (size === 8) return buf.readDoubleBE(pos + 1);
        throw new PlistError(`Unsupported real size ${size}`);
      }
      case 0x3: {
        if (pos + 9 > buf.length) throw new PlistError('Binary plist date out of bounds');
        return new Date(APPLE_EPOCH_MS + buf.readDoubleBE(pos + 1) * 1000);
      }
      case 0x4: {
        const [len, start] = readCount(pos, low);
        checkRange(start, len, buf.length);
        return Buffer.from(buf.subarray(start, start + len));
      }
      case 0x5: {
        const [len, start] = readCount(pos, low);
        checkRange(start, len, buf.length);
        return buf.toString('latin1', start, start + len);
      }
      case 0x6: {
        const [len, start] = readCount(pos, low);
        checkRange(start, len * 2, buf.length);
        const copy = Buffer.from(buf.subarray(start, start + len * 2));
        copy.swap16();
        return copy.toString('utf16le');
      }
      case 0x8:
        return { UID: readUInt(pos + 1, low + 1) };
      case 0xa:
      case 0xc: {
        const [count, start] = readCount(pos, low);
        checkRange(start, count * refSize, buf.length);
        stack.add(ref);
        const out = [];
        for (let i = 0; i < count; i++) {
          out.push(parseObject(readUInt(start + i * refSize, refSize), depth + 1));
        }
        stack.delete(ref);
        return out;
      }
      case 0xd: {
        const [count, start] = readCount(pos, low);
        checkRange(start, count * refSize * 2, buf.length);
        stack.add(ref);
        const out = Object.create(null);
        for (let i = 0; i < count; i++) {
          const key = parseObject(readUInt(start + i * refSize, refSize), depth + 1);
          if (typeof key !== 'string') throw new PlistError('Binary plist dictionary key is not a string');
          out[key] = parseObject(readUInt(start + (count + i) * refSize, refSize), depth + 1);
        }
        stack.delete(ref);
        return out;
      }
      default:
        throw new PlistError(`Unsupported binary plist marker 0x${marker.toString(16)}`);
    }
  };

  return parseObject(topObject, 0);
}

function checkRange(start, len, total) {
  if (start < 0 || len < 0 || start + len > total) {
    throw new PlistError('Binary plist value is out of bounds');
  }
}

function toSafeNumber(big) {
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new PlistError('Binary plist value is too large');
  return Number(big);
}

function toNumberOrBigInt(big) {
  if (big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(big);
  }
  return big;
}

// ---------------------------------------------------------------------------
// XML plist
// ---------------------------------------------------------------------------

const TOKEN_RE =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>|([^<]+)/g;

function tokenize(xml) {
  const tokens = [];
  TOKEN_RE.lastIndex = 0;
  let match;
  let last = 0;
  while ((match = TOKEN_RE.exec(xml)) !== null) {
    if (match.index !== last) throw new PlistError('XML plist contains malformed markup');
    last = TOKEN_RE.lastIndex;
    if (match[1] !== undefined) {
      tokens.push({ type: 'text', value: match[1] });
    } else if (match[3] !== undefined) {
      if (match[2] === '/') tokens.push({ type: 'close', name: match[3] });
      else tokens.push({ type: 'open', name: match[3], selfClosing: match[5] === '/' });
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'text', value: decodeEntities(match[6]) });
    }
    // comments, processing instructions and doctype are skipped
  }
  if (last !== xml.length) throw new PlistError('XML plist contains malformed markup');
  return tokens;
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, entity) => {
    switch (entity) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return String.fromCodePoint(code);
      }
    }
  });
}

/**
 * @param {string} xml
 */
export function parseXmlPlist(xml) {
  const tokens = tokenize(xml);
  let i = 0;

  const skipWhitespace = () => {
    while (i < tokens.length && tokens[i].type === 'text' && /^\s*$/.test(tokens[i].value)) i++;
  };

  const readText = (name) => {
    let text = '';
    while (i < tokens.length && tokens[i].type === 'text') text += tokens[i++].value;
    const close = tokens[i++];
    if (!close || close.type !== 'close' || close.name !== name) {
      throw new PlistError(`XML plist: expected </${name}>`);
    }
    return text;
  };

  const parseValue = (depth) => {
    if (depth > MAX_DEPTH) throw new PlistError('XML plist is nested too deeply');
    skipWhitespace();
    const tok = tokens[i++];
    if (!tok || tok.type !== 'open') throw new PlistError('XML plist: expected a value element');
    const { name, selfClosing } = tok;

    switch (name) {
      case 'dict': {
        const out = Object.create(null);
        if (selfClosing) return out;
        for (;;) {
          skipWhitespace();
          const next = tokens[i];
          if (!next) throw new PlistError('XML plist: unterminated <dict>');
          if (next.type === 'close' && next.name === 'dict') { i++; return out; }
          if (next.type !== 'open' || next.name !== 'key') throw new PlistError('XML plist: expected <key> in <dict>');
          i++;
          const key = next.selfClosing ? '' : readText('key');
          out[key] = parseValue(depth + 1);
        }
      }
      case 'array': {
        const out = [];
        if (selfClosing) return out;
        for (;;) {
          skipWhitespace();
          const next = tokens[i];
          if (!next) throw new PlistError('XML plist: unterminated <array>');
          if (next.type === 'close' && next.name === 'array') { i++; return out; }
          out.push(parseValue(depth + 1));
        }
      }
      case 'string':
        return selfClosing ? '' : readText('string');
      case 'integer': {
        const text = selfClosing ? '' : readText('integer').trim();
        if (!/^[+-]?(\d+|0x[0-9a-fA-F]+)$/.test(text)) throw new PlistError(`XML plist: invalid integer "${text}"`);
        const big = BigInt(text.replace(/^\+/, ''));
        return toNumberOrBigInt(big);
      }
      case 'real': {
        const text = selfClosing ? '' : readText('real').trim();
        const n = Number(text);
        if (text === '' || (Number.isNaN(n) && !/^nan$/i.test(text))) throw new PlistError(`XML plist: invalid real "${text}"`);
        return n;
      }
      case 'true':
        if (!selfClosing) readText('true');
        return true;
      case 'false':
        if (!selfClosing) readText('false');
        return false;
      case 'date': {
        const text = selfClosing ? '' : readText('date').trim();
        const d = new Date(text);
        if (Number.isNaN(d.getTime())) throw new PlistError(`XML plist: invalid date "${text}"`);
        return d;
      }
      case 'data': {
        const text = selfClosing ? '' : readText('data');
        return Buffer.from(text.replace(/\s+/g, ''), 'base64');
      }
      default:
        throw new PlistError(`XML plist: unsupported element <${name}>`);
    }
  };

  skipWhitespace();
  const first = tokens[i];
  if (first && first.type === 'open' && first.name === 'plist') {
    i++;
    if (first.selfClosing) return null;
    const value = parseValue(0);
    skipWhitespace();
    const close = tokens[i++];
    if (!close || close.type !== 'close' || close.name !== 'plist') throw new PlistError('XML plist: expected </plist>');
    return value;
  }
  return parseValue(0);
}
