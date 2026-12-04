// Extract code-signing entitlements from a Mach-O executable (thin or fat).
//
// Entitlements live in the code signature, which LC_CODE_SIGNATURE points at.
// The signature is a big-endian "SuperBlob" whose entitlements slot holds an
// XML property list. Unsigned binaries simply have no entitlements.

import { parsePlist } from './plist.js';

const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const MH_MAGIC = 0xfeedface;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM = 0xcefaedfe;
const MH_CIGAM_64 = 0xcffaedfe;
const LC_CODE_SIGNATURE = 0x1d;
const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const CSMAGIC_EMBEDDED_ENTITLEMENTS = 0xfade7171;

const CPU_NAMES = new Map([
  [7, 'i386'],
  [0x01000007, 'x86_64'],
  [12, 'arm'],
  [0x0100000c, 'arm64'],
  [0x0200000c, 'arm64_32'],
]);

export class MachOError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MachOError';
  }
}

/**
 * @typedef {object} SliceInfo
 * @property {string} arch
 * @property {boolean} signed
 * @property {Record<string, any>|null} entitlements
 */

/**
 * Read entitlements from every architecture slice of a Mach-O binary.
 * @param {Buffer} buf
 * @returns {{ slices: SliceInfo[], signed: boolean, entitlements: Record<string, any>|null }}
 */
export function readEntitlements(buf) {
  if (buf.length < 8) throw new MachOError('File is too small to be a Mach-O binary');
  const magicBE = buf.readUInt32BE(0);
  const slices = [];

  if (magicBE === FAT_MAGIC || magicBE === FAT_MAGIC_64) {
    const is64 = magicBE === FAT_MAGIC_64;
    const count = buf.readUInt32BE(4);
    // 0xcafebabe is also the Java class-file magic; real fat headers have few slices.
    if (count === 0 || count > 32) throw new MachOError('Not a Mach-O fat binary');
    const entrySize = is64 ? 32 : 20;
    if (8 + count * entrySize > buf.length) throw new MachOError('Fat header is truncated');
    for (let i = 0; i < count; i++) {
      const p = 8 + i * entrySize;
      const offset = is64 ? Number(buf.readBigUInt64BE(p + 8)) : buf.readUInt32BE(p + 8);
      const size = is64 ? Number(buf.readBigUInt64BE(p + 16)) : buf.readUInt32BE(p + 12);
      if (offset + size > buf.length) throw new MachOError('Fat slice is out of bounds');
      slices.push(readThin(buf.subarray(offset, offset + size)));
    }
  } else {
    slices.push(readThin(buf));
  }

  const signedSlices = slices.filter((s) => s.signed);
  let entitlements = null;
  for (const slice of slices) {
    if (!slice.entitlements) continue;
    entitlements = mergeEntitlements(entitlements ?? Object.create(null), slice.entitlements);
  }
  return { slices, signed: signedSlices.length > 0, entitlements };
}

function mergeEntitlements(a, b) {
  const out = Object.assign(Object.create(null), a);
  for (const key of Object.keys(b)) if (!(key in out)) out[key] = b[key];
  return out;
}

/**
 * @param {Buffer} buf a single-architecture Mach-O image
 * @returns {SliceInfo}
 */
function readThin(buf) {
  if (buf.length < 28) throw new MachOError('Mach-O header is truncated');
  const magicLE = buf.readUInt32LE(0);
  let little;
  let is64;
  if (magicLE === MH_MAGIC || magicLE === MH_MAGIC_64) {
    little = true;
    is64 = magicLE === MH_MAGIC_64;
  } else if (magicLE === MH_CIGAM || magicLE === MH_CIGAM_64) {
    little = false;
    is64 = magicLE === MH_CIGAM_64;
  } else {
    throw new MachOError('Not a Mach-O binary');
  }
  const u32 = (pos) => {
    if (pos + 4 > buf.length) throw new MachOError('Mach-O read out of bounds');
    return little ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos);
  };

  const cputype = u32(4);
  const arch = CPU_NAMES.get(cputype) ?? `cpu-${cputype}`;
  const ncmds = u32(16);
  const sizeofcmds = u32(20);
  const headerSize = is64 ? 32 : 28;
  if (headerSize + sizeofcmds > buf.length) throw new MachOError('Mach-O load commands are truncated');

  let pos = headerSize;
  const end = headerSize + sizeofcmds;
  for (let i = 0; i < ncmds && pos + 8 <= end; i++) {
    const cmd = u32(pos);
    const cmdsize = u32(pos + 4);
    if (cmdsize < 8 || pos + cmdsize > end) throw new MachOError('Malformed Mach-O load command');
    if (cmd === LC_CODE_SIGNATURE) {
      const dataoff = u32(pos + 8);
      const datasize = u32(pos + 12);
      if (dataoff + datasize > buf.length) throw new MachOError('Code signature is out of bounds');
      return { arch, signed: true, entitlements: readSuperBlob(buf.subarray(dataoff, dataoff + datasize)) };
    }
    pos += cmdsize;
  }
  return { arch, signed: false, entitlements: null };
}

/**
 * @param {Buffer} sig
 */
function readSuperBlob(sig) {
  if (sig.length < 12 || sig.readUInt32BE(0) !== CSMAGIC_EMBEDDED_SIGNATURE) {
    throw new MachOError('Code signature has an unexpected format');
  }
  const length = Math.min(sig.readUInt32BE(4), sig.length);
  const count = sig.readUInt32BE(8);
  if (12 + count * 8 > length) throw new MachOError('Code signature index is truncated');

  for (let i = 0; i < count; i++) {
    const type = sig.readUInt32BE(12 + i * 8);
    const offset = sig.readUInt32BE(16 + i * 8);
    if (offset + 8 > length) continue;
    const magic = sig.readUInt32BE(offset);
    // Slot 5 normally holds the XML entitlements; checking the blob magic also
    // skips the DER-encoded copy (0xfade7172) that newer signatures carry.
    if (magic !== CSMAGIC_EMBEDDED_ENTITLEMENTS) continue;
    const blobLength = sig.readUInt32BE(offset + 4);
    if (blobLength < 8 || offset + blobLength > length) throw new MachOError('Entitlements blob is truncated');
    const xml = sig.subarray(offset + 8, offset + blobLength);
    if (xml.length === 0) return Object.create(null);
    const value = parsePlist(xml);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new MachOError('Entitlements are not a dictionary');
    }
    return value;
  }
  // Signed (e.g. ad-hoc) but with no entitlements blob.
  return Object.create(null);
}
