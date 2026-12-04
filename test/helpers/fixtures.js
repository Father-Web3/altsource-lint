// Builders for synthetic test inputs: ZIP archives, Mach-O binaries with code
// signatures, XML plists and whole IPAs. Nothing here is downloaded.

import { deflateRawSync, crc32 } from 'node:zlib';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * @param {{ name: string, data?: Buffer|string, store?: boolean }[]} files
 * @returns {Buffer}
 */
export function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = f.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const isDir = f.name.endsWith('/');
    const store = f.store || isDir;
    const body = store ? data : deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** @param {any} value */
export function xmlPlist(value) {
  const enc = (v, indent) => {
    const pad = '\t'.repeat(indent);
    if (typeof v === 'string') return `${pad}<string>${escapeXml(v)}</string>`;
    if (typeof v === 'boolean') return `${pad}<${v}/>`;
    if (Number.isInteger(v)) return `${pad}<integer>${v}</integer>`;
    if (typeof v === 'number') return `${pad}<real>${v}</real>`;
    if (Array.isArray(v)) return `${pad}<array>\n${v.map((x) => enc(x, indent + 1)).join('\n')}\n${pad}</array>`;
    const entries = Object.entries(v).map(([k, x]) => `${pad}\t<key>${escapeXml(k)}</key>\n${enc(x, indent + 1)}`);
    return `${pad}<dict>\n${entries.join('\n')}\n${pad}</dict>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${enc(value, 0)}
</plist>
`;
}

function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A minimal 64-bit little-endian Mach-O with an optional code signature.
 * @param {{ entitlements?: Record<string, any>|null, signed?: boolean, cputype?: number, derToo?: boolean }} [opts]
 */
export function makeMachO({ entitlements = null, signed = true, cputype = 0x0100000c, derToo = false } = {}) {
  // A filler load command (LC_UUID, 24 bytes) so the parser walks past something.
  const uuid = Buffer.alloc(24);
  uuid.writeUInt32LE(0x1b, 0);
  uuid.writeUInt32LE(24, 4);

  let signature = Buffer.alloc(0);
  if (signed) {
    const blobs = [];
    // CodeDirectory placeholder (slot 0)
    const cdBlob = Buffer.alloc(16);
    cdBlob.writeUInt32BE(0xfade0c02, 0);
    cdBlob.writeUInt32BE(16, 4);
    blobs.push({ type: 0, data: cdBlob });
    if (derToo) {
      const der = Buffer.alloc(12);
      der.writeUInt32BE(0xfade7172, 0);
      der.writeUInt32BE(12, 4);
      blobs.push({ type: 7, data: der });
    }
    if (entitlements) {
      const xml = Buffer.from(xmlPlist(entitlements));
      const ent = Buffer.alloc(8 + xml.length);
      ent.writeUInt32BE(0xfade7171, 0);
      ent.writeUInt32BE(ent.length, 4);
      xml.copy(ent, 8);
      blobs.push({ type: 5, data: ent });
    }
    const headerLen = 12 + blobs.length * 8;
    let cursor = headerLen;
    const index = Buffer.alloc(headerLen);
    index.writeUInt32BE(0xfade0cc0, 0);
    index.writeUInt32BE(blobs.length, 8);
    blobs.forEach((b, i) => {
      index.writeUInt32BE(b.type, 12 + i * 8);
      index.writeUInt32BE(cursor, 16 + i * 8);
      cursor += b.data.length;
    });
    index.writeUInt32BE(cursor, 4);
    signature = Buffer.concat([index, ...blobs.map((b) => b.data)]);
  }

  const cmds = [uuid];
  const sigCmd = Buffer.alloc(16);
  if (signed) cmds.push(sigCmd);
  const sizeofcmds = cmds.reduce((n, c) => n + c.length, 0);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cputype, 4);
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  header.writeUInt32LE(cmds.length, 16);
  header.writeUInt32LE(sizeofcmds, 20);
  const text = Buffer.alloc(64, 0x90);
  const dataoff = 32 + sizeofcmds + text.length;
  if (signed) {
    sigCmd.writeUInt32LE(0x1d, 0);
    sigCmd.writeUInt32LE(16, 4);
    sigCmd.writeUInt32LE(dataoff, 8);
    sigCmd.writeUInt32LE(signature.length, 12);
  }
  return Buffer.concat([header, ...cmds, text, signature]);
}

/** Wrap thin Mach-O images in a fat (universal) container. */
export function makeFat(slices) {
  const align = 16;
  const header = Buffer.alloc(8 + slices.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  const parts = [header];
  let offset = Math.ceil(header.length / align) * align;
  parts.push(Buffer.alloc(offset - header.length));
  slices.forEach((s, i) => {
    const p = 8 + i * 20;
    header.writeUInt32BE(s.readUInt32LE(4), p);
    header.writeUInt32BE(offset, p + 8);
    header.writeUInt32BE(s.length, p + 12);
    header.writeUInt32BE(4, p + 16);
    parts.push(s);
    offset += s.length;
    const padded = Math.ceil(offset / align) * align;
    parts.push(Buffer.alloc(padded - offset));
    offset = padded;
  });
  return Buffer.concat(parts);
}

/**
 * Build a synthetic .ipa and write it to a temp directory.
 * @param {object} [opts]
 * @returns {Promise<string>} path to the .ipa
 */
export async function makeIpa({
  name = 'Demo',
  bundleIdentifier = 'com.example.demo',
  version = '1.2.0',
  buildVersion = '42',
  minOS = '15.0',
  entitlements = { 'com.apple.security.application-groups': ['group.com.example.demo'], 'application-identifier': 'TEAM.com.example.demo' },
  privacy = { NSCameraUsageDescription: 'Scan QR codes' },
  extraInfo = {},
  extensions = [],
  binaryInfoPlist = null,
  fileName = 'Demo.ipa',
} = {}) {
  const app = `Payload/${name}.app/`;
  const info = {
    CFBundleIdentifier: bundleIdentifier,
    CFBundleShortVersionString: version,
    CFBundleVersion: buildVersion,
    CFBundleExecutable: name,
    CFBundleDisplayName: name,
    ...(minOS ? { MinimumOSVersion: minOS } : {}),
    ...privacy,
    ...extraInfo,
  };
  const files = [
    { name: 'Payload/' },
    { name: app },
    { name: `${app}Info.plist`, data: binaryInfoPlist ?? xmlPlist(info) },
    { name: `${app}${name}`, data: makeMachO({ entitlements }) },
    { name: `${app}Assets.car`, data: Buffer.alloc(2048, 7), store: true },
  ];
  for (const ext of extensions) {
    const dir = `${app}PlugIns/${ext.name}.appex/`;
    files.push(
      { name: dir },
      {
        name: `${dir}Info.plist`,
        data: xmlPlist({
          CFBundleIdentifier: `${bundleIdentifier}.${ext.name}`,
          CFBundleExecutable: ext.name,
          ...(ext.privacy ?? {}),
        }),
      },
      { name: `${dir}${ext.name}`, data: makeMachO({ entitlements: ext.entitlements ?? null, signed: ext.signed ?? true }) },
    );
  }
  const dir = await mkdtemp(join(tmpdir(), 'altsource-lint-test-'));
  const file = join(dir, fileName);
  await writeFile(file, makeZip(files));
  return file;
}

/** Write text to a temp file and return its path. */
export async function tempFile(name, contents) {
  const dir = await mkdtemp(join(tmpdir(), 'altsource-lint-test-'));
  const file = join(dir, name);
  await writeFile(file, contents);
  return file;
}

/** A valid source for the default makeIpa() output (size/sha256 filled in by callers). */
export function goodSource(overrides = {}) {
  return {
    name: 'Example Source',
    identifier: 'com.example.source',
    subtitle: 'Apps by Example',
    iconURL: 'https://example.com/icon.png',
    website: 'https://example.com',
    tintColor: '#5C7AEA',
    apps: [
      {
        name: 'Demo',
        bundleIdentifier: 'com.example.demo',
        developerName: 'Example',
        localizedDescription: 'A demo app.',
        iconURL: 'https://example.com/demo.png',
        category: 'utilities',
        versions: [
          {
            version: '1.2.0',
            buildVersion: '42',
            date: '2026-11-30T12:00:00Z',
            localizedDescription: 'Bug fixes.',
            downloadURL: 'https://example.com/Demo-1.2.0.ipa',
            size: 1000,
            sha256: 'a'.repeat(64),
            minOSVersion: '15.0',
          },
          {
            version: '1.1.0',
            buildVersion: '40',
            date: '2026-10-01',
            downloadURL: 'https://example.com/Demo-1.1.0.ipa',
            size: 900,
          },
        ],
        appPermissions: {
          entitlements: ['com.apple.security.application-groups'],
          privacy: { NSCameraUsageDescription: 'Scan QR codes' },
        },
      },
    ],
    news: [
      { title: 'Welcome', identifier: 'welcome', caption: 'Hello!', date: '2026-11-30', appID: 'com.example.demo' },
    ],
    ...overrides,
  };
}
