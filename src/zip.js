// Minimal random-access ZIP reader (stored + deflate, ZIP64 aware).
// Reads only the central directory up front; entries are inflated on demand,
// so inspecting a 2 GB IPA only touches the few files we actually need.

import { open } from 'node:fs/promises';
import { createInflateRaw } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {number} method
 * @property {number} flags
 * @property {number} compressedSize
 * @property {number} size
 * @property {number} localHeaderOffset
 * @property {boolean} isDirectory
 */

/**
 * Open a ZIP archive for reading.
 * @param {string} path
 */
export async function openZip(path) {
  const fh = await open(path, 'r');
  try {
    const { size: fileSize } = await fh.stat();
    const entries = await readCentralDirectory(fh, fileSize);
    return new ZipReader(fh, entries, fileSize);
  } catch (err) {
    await fh.close();
    throw err;
  }
}

class ZipReader {
  constructor(fh, entries, fileSize) {
    this.fh = fh;
    this.fileSize = fileSize;
    /** @type {Map<string, ZipEntry>} */
    this.entries = new Map(entries.map((e) => [e.name, e]));
  }

  /** @returns {string[]} */
  names() {
    return [...this.entries.keys()];
  }

  /** @param {string} name */
  get(name) {
    return this.entries.get(name);
  }

  /**
   * Read and decompress an entry fully into memory.
   * @param {ZipEntry|string} entryOrName
   * @param {{ maxSize?: number }} [options]
   * @returns {Promise<Buffer>}
   */
  async read(entryOrName, { maxSize = 1024 * 1024 * 1024 } = {}) {
    const entry = typeof entryOrName === 'string' ? this.entries.get(entryOrName) : entryOrName;
    if (!entry) throw new ZipError(`Entry not found: ${entryOrName}`);
    if (entry.flags & 0x1) throw new ZipError(`Entry is encrypted: ${entry.name}`);
    if (entry.size > maxSize) throw new ZipError(`Entry is larger than the ${maxSize}-byte limit: ${entry.name}`);

    const header = Buffer.alloc(30);
    await readExactly(this.fh, header, entry.localHeaderOffset);
    if (header.readUInt32LE(0) !== LOCAL_SIG) throw new ZipError(`Bad local header for ${entry.name}`);
    const dataStart = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (dataStart + entry.compressedSize > this.fileSize) throw new ZipError(`Entry data is truncated: ${entry.name}`);

    if (entry.method === 0) {
      const out = Buffer.alloc(entry.compressedSize);
      await readExactly(this.fh, out, dataStart);
      return out;
    }
    if (entry.method !== 8) throw new ZipError(`Unsupported compression method ${entry.method} for ${entry.name}`);
    if (entry.compressedSize === 0) return Buffer.alloc(0);

    const source = this.fh.createReadStream({
      start: dataStart,
      end: dataStart + entry.compressedSize - 1,
      autoClose: false,
    });
    const inflate = createInflateRaw();
    const chunks = [];
    let total = 0;
    await new Promise((resolve, reject) => {
      const fail = (err) => {
        source.destroy();
        inflate.destroy();
        reject(err instanceof ZipError ? err : new ZipError(`Failed to inflate ${entry.name}: ${err.message}`));
      };
      inflate.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxSize || total > entry.size) {
          fail(new ZipError(`Entry inflates past its declared size: ${entry.name}`));
          return;
        }
        chunks.push(chunk);
      });
      inflate.on('end', resolve);
      inflate.on('error', fail);
      source.on('error', fail);
      source.pipe(inflate);
    });
    const out = Buffer.concat(chunks, total);
    if (out.length !== entry.size) throw new ZipError(`Size mismatch after inflating ${entry.name}`);
    return out;
  }

  async close() {
    await this.fh.close();
  }
}

async function readExactly(fh, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await fh.read(buffer, offset, buffer.length - offset, position + offset);
    if (bytesRead === 0) throw new ZipError('Unexpected end of file');
    offset += bytesRead;
  }
}

async function readCentralDirectory(fh, fileSize) {
  if (fileSize < 22) throw new ZipError('Not a ZIP file (too small)');
  const tailSize = Math.min(fileSize, 22 + 0xffff);
  const tail = Buffer.alloc(tailSize);
  await readExactly(fh, tail, fileSize - tailSize);

  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('Not a ZIP file (no end-of-central-directory record)');

  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorPos = eocd - 20;
    if (locatorPos >= 0 && tail.readUInt32LE(locatorPos) === ZIP64_LOCATOR_SIG) {
      const zip64Offset = Number(tail.readBigUInt64LE(locatorPos + 8));
      const rec = Buffer.alloc(56);
      await readExactly(fh, rec, zip64Offset);
      if (rec.readUInt32LE(0) !== ZIP64_EOCD_SIG) throw new ZipError('Bad ZIP64 end-of-central-directory record');
      count = Number(rec.readBigUInt64LE(32));
      cdSize = Number(rec.readBigUInt64LE(40));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }
  }

  if (cdOffset + cdSize > fileSize) throw new ZipError('Central directory is out of bounds');
  const cd = Buffer.alloc(cdSize);
  await readExactly(fh, cd, cdOffset);

  const entries = [];
  let pos = 0;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== CENTRAL_SIG) {
      throw new ZipError('Corrupt central directory');
    }
    const flags = cd.readUInt16LE(pos + 8);
    const method = cd.readUInt16LE(pos + 10);
    let compressedSize = cd.readUInt32LE(pos + 20);
    let size = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    let localHeaderOffset = cd.readUInt32LE(pos + 42);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cd.length) throw new ZipError('Corrupt central directory entry');
    const name = cd.toString('utf8', pos + 46, nameEnd);

    // ZIP64 extended information extra field
    let extraPos = nameEnd;
    const extraEnd = nameEnd + extraLen;
    while (extraPos + 4 <= extraEnd) {
      const id = cd.readUInt16LE(extraPos);
      const len = cd.readUInt16LE(extraPos + 2);
      if (id === 0x0001) {
        let p = extraPos + 4;
        if (size === 0xffffffff && p + 8 <= extraPos + 4 + len) { size = Number(cd.readBigUInt64LE(p)); p += 8; }
        if (compressedSize === 0xffffffff && p + 8 <= extraPos + 4 + len) { compressedSize = Number(cd.readBigUInt64LE(p)); p += 8; }
        if (localHeaderOffset === 0xffffffff && p + 8 <= extraPos + 4 + len) { localHeaderOffset = Number(cd.readBigUInt64LE(p)); p += 8; }
      }
      extraPos += 4 + len;
    }

    entries.push({
      name,
      method,
      flags,
      compressedSize,
      size,
      localHeaderOffset,
      isDirectory: name.endsWith('/'),
    });
    pos = extraEnd + commentLen;
  }
  return entries;
}
