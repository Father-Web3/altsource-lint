// Inspect an .ipa: the facts AltStore checks a source against at install time.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { openZip } from './zip.js';
import { parsePlist } from './plist.js';
import { readEntitlements } from './macho.js';

/** Entitlements AltStore adds itself; sources should not list them. */
export const AUTOMATIC_ENTITLEMENTS = Object.freeze([
  'application-identifier',
  'com.apple.developer.team-identifier',
]);

const MAIN_INFO_RE = /^Payload\/([^/]+\.app)\/Info\.plist$/;

export class IpaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IpaError';
  }
}

/**
 * @typedef {object} BundleInfo
 * @property {string} path            path inside the IPA, e.g. "Payload/App.app/PlugIns/Share.appex"
 * @property {string} bundleIdentifier
 * @property {string|undefined} executable
 * @property {boolean} signed
 * @property {string[]} entitlements  sorted keys, automatic ones removed
 * @property {Record<string,string>} privacy  NS*UsageDescription keys
 * @property {string[]} infoKeys      every top-level Info.plist key
 */

/**
 * @typedef {object} IpaInfo
 * @property {string} file
 * @property {number} size
 * @property {string|undefined} sha256
 * @property {string} name
 * @property {string} bundleIdentifier
 * @property {string} version         CFBundleShortVersionString
 * @property {string} buildVersion    CFBundleVersion
 * @property {string|undefined} minOSVersion
 * @property {boolean} signed
 * @property {string[]} entitlements  union across app + extensions
 * @property {Record<string,string>} privacy  union across app + extensions (app text wins)
 * @property {BundleInfo} app
 * @property {BundleInfo[]} extensions
 * @property {string[]} notes
 */

/**
 * @param {string} file
 * @param {{ hash?: boolean, ignoreEntitlements?: string[] }} [options]
 * @returns {Promise<IpaInfo>}
 */
export async function inspectIpa(file, { hash = true, ignoreEntitlements = [] } = {}) {
  const ignored = new Set([...AUTOMATIC_ENTITLEMENTS, ...ignoreEntitlements]);
  const { size } = await stat(file);
  const sha256 = hash ? await sha256File(file) : undefined;

  let zip;
  try {
    zip = await openZip(file);
  } catch (err) {
    throw new IpaError(`${file} is not a valid .ipa (${err.message})`);
  }

  try {
    const names = zip.names();
    const mainInfos = names.filter((n) => MAIN_INFO_RE.test(n));
    if (mainInfos.length === 0) throw new IpaError(`${file} has no Payload/*.app/Info.plist`);
    if (mainInfos.length > 1) throw new IpaError(`${file} contains more than one app in Payload/`);
    const appDir = mainInfos[0].slice(0, -'Info.plist'.length); // "Payload/App.app/"

    const notes = [];
    const app = await readBundle(zip, appDir, ignored, notes);
    const info = app.plist;

    const extRe = new RegExp(`^${escapeRe(appDir)}(?:PlugIns|Extensions)/[^/]+\\.appex/Info\\.plist$`);
    const extensions = [];
    for (const name of names.filter((n) => extRe.test(n)).sort()) {
      extensions.push(await readBundle(zip, name.slice(0, -'Info.plist'.length), ignored, notes));
    }

    const entitlements = new Set(app.entitlements);
    for (const ext of extensions) for (const e of ext.entitlements) entitlements.add(e);

    const privacy = Object.create(null);
    for (const ext of extensions) Object.assign(privacy, ext.privacy);
    Object.assign(privacy, app.privacy);

    const bundleIdentifier = str(info.CFBundleIdentifier);
    const version = str(info.CFBundleShortVersionString);
    const buildVersion = str(info.CFBundleVersion);
    if (!bundleIdentifier) throw new IpaError(`${file}: Info.plist has no CFBundleIdentifier`);
    if (!version) notes.push('Info.plist has no CFBundleShortVersionString');
    if (!buildVersion) notes.push('Info.plist has no CFBundleVersion');

    return {
      file,
      size,
      sha256,
      name: str(info.CFBundleDisplayName) ?? str(info.CFBundleName) ?? appDir.slice(8, -5),
      bundleIdentifier,
      version: version ?? '',
      buildVersion: buildVersion ?? '',
      minOSVersion: str(info.MinimumOSVersion),
      signed: app.signed && extensions.every((e) => e.signed),
      entitlements: [...entitlements].sort(),
      privacy: sortObject(privacy),
      app: stripPlist(app),
      extensions: extensions.map(stripPlist),
      notes,
    };
  } finally {
    await zip.close();
  }
}

async function readBundle(zip, dir, ignored, notes) {
  const plistBuf = await zip.read(`${dir}Info.plist`, { maxSize: 16 * 1024 * 1024 });
  const plist = parsePlist(plistBuf);
  if (!plist || typeof plist !== 'object' || Array.isArray(plist)) {
    throw new IpaError(`${dir}Info.plist is not a dictionary`);
  }
  const path = dir.replace(/\/$/, '');
  const executable = str(plist.CFBundleExecutable);
  let signed = false;
  let entitlements = [];

  if (!executable) {
    notes.push(`${path}: Info.plist has no CFBundleExecutable, so its entitlements were not read`);
  } else if (!zip.get(`${dir}${executable}`)) {
    notes.push(`${path}: executable "${executable}" is missing from the IPA`);
  } else {
    const binary = await zip.read(`${dir}${executable}`);
    try {
      const result = readEntitlements(binary);
      signed = result.signed;
      entitlements = Object.keys(result.entitlements ?? {}).filter((k) => !ignored.has(k));
      if (!signed) notes.push(`${path}: executable is not code-signed, so it carries no entitlements`);
    } catch (err) {
      notes.push(`${path}: could not read entitlements (${err.message})`);
    }
  }

  const privacy = Object.create(null);
  for (const [key, value] of Object.entries(plist)) {
    if (key.endsWith('UsageDescription') && typeof value === 'string') privacy[key] = value;
  }

  return {
    path,
    bundleIdentifier: str(plist.CFBundleIdentifier) ?? '',
    executable,
    signed,
    entitlements: entitlements.sort(),
    privacy,
    infoKeys: Object.keys(plist).sort(),
    plist,
  };
}

function stripPlist({ plist, ...rest }) {
  return rest;
}

function str(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  return undefined;
}

function sortObject(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) out[key] = obj[key];
  return out;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} file
 * @returns {Promise<string>}
 */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}
