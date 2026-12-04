// JSON parser that remembers the line/column of every value, so lint results
// can point at the exact line (and GitHub can annotate it in a pull request).
// It also explains the mistakes people make when hand-editing sources, such as
// trailing commas copied from documentation examples.

export class JsonSyntaxError extends Error {
  constructor(message, line, column) {
    super(`${message} (line ${line}, column ${column})`);
    this.name = 'JsonSyntaxError';
    this.reason = message;
    this.line = line;
    this.column = column;
  }
}

/**
 * @param {string} text
 * @param {{ lenient?: boolean }} [options]  lenient: accept comments and trailing commas
 *   (allowed by AltStore 2's JSON5 support) and report them in `relaxations` instead
 * @returns {{ value: any, locations: Map<string, { line: number, column: number }>,
 *   relaxations: { kind: 'comment'|'trailing-comma', line: number, column: number }[] }}
 *   locations maps a path like "apps[0].versions[1].size" to where its value starts
 *   (for object members: where the key starts).
 */
export function parseJsonWithLocations(text, { lenient = false } = {}) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const locations = new Map();
  /** @type {{ kind: 'comment'|'trailing-comma', line: number, column: number }[]} */
  const relaxations = [];
  let pos = 0;
  let line = 1;
  let col = 1;

  const here = () => ({ line, column: col });
  const fail = (message) => { throw new JsonSyntaxError(message, line, col); };

  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (text.charCodeAt(pos) === 10) { line++; col = 1; } else { col++; }
      pos++;
    }
  };

  const skipWs = () => {
    for (;;) {
      const c = text[pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { advance(); continue; }
      if (c === '/' && (text[pos + 1] === '/' || text[pos + 1] === '*')) {
        if (!lenient) fail('Comments are not allowed in JSON');
        relaxations.push({ kind: 'comment', ...here() });
        const block = text[pos + 1] === '*';
        advance(2);
        while (pos < text.length && !(block ? text.startsWith('*/', pos) : text[pos] === '\n')) advance();
        if (block) {
          if (pos >= text.length) fail('Unterminated /* comment');
          advance(2);
        }
        continue;
      }
      return;
    }
  };

  const parseString = () => {
    advance(); // opening quote
    let out = '';
    for (;;) {
      if (pos >= text.length) fail('Unterminated string');
      const c = text[pos];
      if (c === '"') { advance(); return out; }
      if (c === '\n') fail('Unterminated string (strings cannot contain raw line breaks; use \\n)');
      if (c.charCodeAt(0) < 0x20) fail('Control characters must be escaped inside strings');
      if (c === '\\') {
        const e = text[pos + 1];
        const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (e in simple) { out += simple[e]; advance(2); continue; }
        if (e === 'u') {
          const hex = text.slice(pos + 2, pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid \\u escape');
          out += String.fromCharCode(parseInt(hex, 16));
          advance(6);
          continue;
        }
        fail(`Invalid escape sequence \\${e ?? ''}`);
      }
      out += c;
      advance();
    }
  };

  const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  const parseValue = (path, depth) => {
    if (depth > 512) fail('JSON is nested too deeply');
    skipWs();
    locations.set(path, here());
    const c = text[pos];
    if (c === '{') return parseObject(path, depth);
    if (c === '[') return parseArray(path, depth);
    if (c === '"') return parseString();
    if (text.startsWith('true', pos)) { advance(4); return true; }
    if (text.startsWith('false', pos)) { advance(5); return false; }
    if (text.startsWith('null', pos)) { advance(4); return null; }
    NUMBER_RE.lastIndex = pos;
    const m = NUMBER_RE.exec(text);
    if (m) { advance(m[0].length); return Number(m[0]); }
    if (c === "'") fail('Strings must use double quotes, not single quotes');
    if (c === undefined) fail('Unexpected end of file');
    fail(`Unexpected character "${c}"`);
  };

  const parseObject = (path, depth) => {
    advance();
    const out = {};
    skipWs();
    if (text[pos] === '}') { advance(); return out; }
    for (;;) {
      skipWs();
      if (text[pos] !== '"') {
        if (text[pos] === '}') {
          if (!lenient) fail('Trailing comma before "}" is not allowed in JSON');
          relaxations.push({ kind: 'trailing-comma', ...here() });
          advance();
          return out;
        }
        fail('Expected a double-quoted property name');
      }
      const keyLoc = here();
      const key = parseString();
      const childPath = path ? `${path}.${key}` : key;
      skipWs();
      if (text[pos] !== ':') fail(`Expected ":" after property name "${key}"`);
      advance();
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new JsonSyntaxError(`Duplicate key "${key}"`, keyLoc.line, keyLoc.column);
      }
      Object.defineProperty(out, key, {
        value: parseValue(childPath, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
      locations.set(childPath, keyLoc);
      skipWs();
      if (text[pos] === ',') { advance(); continue; }
      if (text[pos] === '}') { advance(); return out; }
      if (text[pos] === '"') fail('Missing comma between properties');
      fail('Expected "," or "}"');
    }
  };

  const parseArray = (path, depth) => {
    advance();
    const out = [];
    skipWs();
    if (text[pos] === ']') { advance(); return out; }
    for (;;) {
      skipWs();
      if (text[pos] === ']') {
        if (!lenient) fail('Trailing comma before "]" is not allowed in JSON');
        relaxations.push({ kind: 'trailing-comma', ...here() });
        advance();
        return out;
      }
      out.push(parseValue(`${path}[${out.length}]`, depth + 1));
      skipWs();
      if (text[pos] === ',') { advance(); continue; }
      if (text[pos] === ']') { advance(); return out; }
      fail('Expected "," or "]" (is a comma missing?)');
    }
  };

  const value = parseValue('', 0);
  skipWs();
  if (pos < text.length) fail('Unexpected content after the end of the JSON value');
  return { value, locations, relaxations };
}

/**
 * Find the best location for a path, walking up to the nearest parent that exists.
 * @param {Map<string, {line:number,column:number}>} locations
 * @param {string} path
 */
export function locate(locations, path) {
  let p = path;
  while (p) {
    const loc = locations.get(p);
    if (loc) return loc;
    const cut = Math.max(p.lastIndexOf('.'), p.lastIndexOf('['));
    if (cut <= 0) break;
    p = p.slice(0, cut);
  }
  return locations.get(p) ?? locations.get('') ?? { line: 1, column: 1 };
}
