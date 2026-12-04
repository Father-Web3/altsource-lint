import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePlist, PlistError } from '../src/plist.js';
import { openZip } from '../src/zip.js';
import { readEntitlements, MachOError } from '../src/macho.js';
import { parseJsonWithLocations, JsonSyntaxError, locate } from '../src/json.js';
import { makeZip, makeMachO, makeFat, xmlPlist } from './helpers/fixtures.js';

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url));

// Both fixtures were written by Python's plistlib from the same dictionary,
// so they check our parsers against an independent implementation.
for (const name of ['info-binary.plist', 'info-xml.plist']) {
  test(`plist: parses ${name} like Python's plistlib wrote it`, async () => {
    const p = parsePlist(await fixture(name));
    assert.equal(p.CFBundleIdentifier, 'com.example.App');
    assert.equal(p.CFBundleShortVersionString, '1.2.3');
    assert.equal(p.CFBundleVersion, '45');
    assert.equal(p.CFBundleDisplayName, 'Example – App ✓');
    assert.equal(p.NSCameraUsageDescription, 'Scan codes');
    assert.equal(p.Count, -7);
    assert.equal(p.Big, 2 ** 40);
    assert.equal(p.Ratio, 1.5);
    assert.equal(p.Flag, true);
    assert.equal(p.Off, false);
    assert.deepEqual([...p.Blob], [0, 1, 2]);
    assert.equal(p.List[0], 'a');
    assert.equal(p.List[1], 1);
    assert.equal(p.List[2].k, 'v');
    assert.equal(p.When.toISOString(), '2024-01-02T03:04:05.000Z');
  });
}

test('plist: dictionaries cannot pollute Object.prototype', () => {
  const p = parsePlist('<plist><dict><key>__proto__</key><dict><key>polluted</key><true/></dict></dict></plist>');
  assert.equal(({}).polluted, undefined);
  assert.equal(p.__proto__.polluted, true);
});

test('plist: XML entities, empty elements and comments', () => {
  const p = parsePlist(`<?xml version="1.0"?><!-- hi --><plist version="1.0"><dict>
    <key>a</key><string>x &amp; y &lt;z&gt; &#x2713;</string>
    <key>b</key><string/>
    <key>c</key><array/>
    <key>d</key><dict/>
  </dict></plist>`);
  assert.equal(p.a, 'x & y <z> ✓');
  assert.equal(p.b, '');
  assert.deepEqual(p.c, []);
  assert.deepEqual(Object.keys(p.d), []);
});

test('plist: rejects malformed input', () => {
  assert.throws(() => parsePlist('<plist><dict><key>a</key></dict></plist>'), PlistError);
  assert.throws(() => parsePlist('<plist><integer>abc</integer></plist>'), PlistError);
  const truncated = Buffer.from('bplist00\x00\x00\x00', 'latin1');
  assert.throws(() => parsePlist(truncated), PlistError);
});

test('zip: reads stored and deflated entries', async () => {
  const big = Buffer.alloc(200_000, 'abc');
  const dir = await mkdtemp(join(tmpdir(), 'zip-'));
  const file = join(dir, 't.zip');
  await writeFile(file, makeZip([
    { name: 'dir/' },
    { name: 'dir/a.txt', data: 'hello', store: true },
    { name: 'dir/b.bin', data: big },
    { name: 'dir/ünïcode.txt', data: 'ok' },
  ]));
  const zip = await openZip(file);
  try {
    assert.deepEqual(zip.names(), ['dir/', 'dir/a.txt', 'dir/b.bin', 'dir/ünïcode.txt']);
    assert.equal((await zip.read('dir/a.txt')).toString(), 'hello');
    assert.ok((await zip.read('dir/b.bin')).equals(big));
    assert.equal((await zip.read('dir/ünïcode.txt')).toString(), 'ok');
    await assert.rejects(zip.read('dir/b.bin', { maxSize: 1000 }), /limit/);
  } finally {
    await zip.close();
  }
});

test('zip: rejects files that are not archives', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zip-'));
  const file = join(dir, 'not.zip');
  await writeFile(file, 'definitely not a zip file');
  await assert.rejects(openZip(file), /Not a ZIP file/);
});

test('macho: reads entitlements from a signed thin binary', () => {
  const bin = makeMachO({ entitlements: { 'get-task-allow': true, 'keychain-access-groups': ['A.b'] }, derToo: true });
  const r = readEntitlements(bin);
  assert.equal(r.signed, true);
  assert.deepEqual(Object.keys(r.entitlements).sort(), ['get-task-allow', 'keychain-access-groups']);
  assert.equal(r.slices[0].arch, 'arm64');
});

test('macho: unsigned and signed-without-entitlements binaries', () => {
  const unsigned = readEntitlements(makeMachO({ signed: false }));
  assert.equal(unsigned.signed, false);
  assert.equal(unsigned.entitlements, null);
  const adhoc = readEntitlements(makeMachO({ entitlements: null }));
  assert.equal(adhoc.signed, true);
  assert.deepEqual(Object.keys(adhoc.entitlements), []);
});

test('macho: merges entitlements across fat slices', () => {
  const fat = makeFat([
    makeMachO({ entitlements: { a: true }, cputype: 0x0100000c }),
    makeMachO({ entitlements: { b: true }, cputype: 0x01000007 }),
  ]);
  const r = readEntitlements(fat);
  assert.deepEqual(r.slices.map((s) => s.arch), ['arm64', 'x86_64']);
  assert.deepEqual(Object.keys(r.entitlements).sort(), ['a', 'b']);
});

test('macho: rejects non-Mach-O data', () => {
  assert.throws(() => readEntitlements(Buffer.from('#!/bin/sh\necho hi\n')), MachOError);
  const javaClass = Buffer.alloc(16);
  javaClass.writeUInt32BE(0xcafebabe, 0);
  javaClass.writeUInt32BE(52, 4); // class-file version, not a slice count
  assert.throws(() => readEntitlements(javaClass), MachOError);
});

test('json: records locations of keys and array items', () => {
  const text = '{\n  "apps": [\n    { "name": "A" },\n    {\n      "name": "B"\n    }\n  ]\n}\n';
  const { value, locations } = parseJsonWithLocations(text);
  assert.equal(value.apps[1].name, 'B');
  assert.deepEqual(locations.get('apps'), { line: 2, column: 3 });
  assert.deepEqual(locations.get('apps[1]'), { line: 4, column: 5 });
  assert.deepEqual(locations.get('apps[1].name'), { line: 5, column: 7 });
  assert.deepEqual(locate(locations, 'apps[1].versions[0].size'), { line: 4, column: 5 });
});

test('json: explains common hand-editing mistakes', () => {
  const cases = [
    ['{"a": 1,}', /Trailing comma/],
    ['{"a": 1 "b": 2}', /Missing comma/],
    ["{'a': 1}", /double-quoted property name/],
    ['{"a": \'x\'}', /double quotes/],
    ['// hi\n{}', /Comments are not allowed/],
    ['{"a": 1, "a": 2}', /Duplicate key "a"/],
    ['{"a": [1, 2,]}', /Trailing comma before "\]"/],
  ];
  for (const [text, re] of cases) {
    assert.throws(() => parseJsonWithLocations(text), (err) => err instanceof JsonSyntaxError && re.test(err.message), text);
  }
  const err = (() => { try { parseJsonWithLocations('{\n  "a": 1,\n}'); } catch (e) { return e; } })();
  assert.equal(err.line, 3);
});

test('json: lenient mode accepts comments and trailing commas but reports them', () => {
  const { value, relaxations } = parseJsonWithLocations('{\n  // note\n  "a": [1, 2,],\n  /* b */ "b": true,\n}', { lenient: true });
  assert.deepEqual(value, { a: [1, 2], b: true });
  assert.deepEqual(relaxations.map((r) => r.kind), ['comment', 'trailing-comma', 'comment', 'trailing-comma']);
  assert.equal(relaxations[0].line, 2);
});

test('json: __proto__ keys become plain data', () => {
  const { value } = parseJsonWithLocations('{"__proto__": {"polluted": true}}');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.keys(value)[0], '__proto__');
});

test('xmlPlist helper round-trips through the parser', () => {
  const v = { s: 'x', n: 3, b: true, a: ['y'], d: { k: 'v' } };
  assert.deepEqual(JSON.parse(JSON.stringify(parsePlist(xmlPlist(v)))), v);
});
