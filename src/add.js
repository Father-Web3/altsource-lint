// Add (or refresh) a version entry in a source from a real .ipa, filling every
// field AltStore verifies: version, buildVersion, size, sha256, minOSVersion and
// appPermissions. Formatting (indentation, trailing newline) is preserved.

import { parseJsonWithLocations } from './json.js';

/**
 * @typedef {import('./ipa.js').IpaInfo} IpaInfo
 */

export class AddError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AddError';
  }
}

/**
 * Expand {version}, {buildVersion}, {bundleIdentifier} and {name} in a URL template.
 * @param {string} template
 * @param {IpaInfo} ipa
 */
export function expandUrlTemplate(template, ipa) {
  return template.replace(/\{(version|buildVersion|bundleIdentifier|name)\}/g, (_, key) => encodeURIComponent(ipa[key]));
}

/**
 * @param {string} sourceText
 * @param {IpaInfo} ipa
 * @param {object} options
 * @param {string} options.url             downloadURL for this IPA (may contain {version} etc.)
 * @param {string} [options.notes]         release notes (localizedDescription)
 * @param {string} [options.date]          ISO 8601 date; defaults to now
 * @param {string} [options.developerName] required when the app is new to the source
 * @param {string} [options.description]   required when the app is new to the source
 * @param {string} [options.iconURL]       required when the app is new to the source
 * @param {string} [options.name]          app name for a new app (defaults to the IPA's display name)
 * @param {boolean} [options.keepPermissions] don't overwrite appPermissions
 * @param {() => Date} [options.now]
 * @returns {{ text: string, changes: string[], appIndex: number }}
 */
export function addVersionToSource(sourceText, ipa, options) {
  const { url, notes, date, developerName, description, iconURL, name, keepPermissions = false, now = () => new Date() } = options;
  if (!url) throw new AddError('A download URL is required (--url).');

  let source;
  let relaxations;
  try {
    ({ value: source, relaxations } = parseJsonWithLocations(sourceText, { lenient: true }));
  } catch (err) {
    throw new AddError(`The source isn't valid JSON (${err.message}). Run \`altsource-lint\` on it first.`);
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new AddError('The source must be a JSON object.');
  if (source.apps === undefined) source.apps = [];
  if (!Array.isArray(source.apps)) throw new AddError('`apps` in the source is not an array.');

  const changes = [];
  if (relaxations.length) changes.push('rewrote the file as strict JSON (removed comments / trailing commas)');
  let appIndex = source.apps.findIndex((a) => a && a.bundleIdentifier === ipa.bundleIdentifier);
  if (appIndex < 0) {
    const missing = [];
    if (!developerName) missing.push('--developer');
    if (!description) missing.push('--description');
    if (!iconURL) missing.push('--icon');
    if (missing.length) {
      throw new AddError(
        `${ipa.bundleIdentifier} isn't in this source yet. To add it as a new app, also pass ${missing.join(', ')}.`,
      );
    }
    source.apps.push({
      name: name ?? ipa.name,
      bundleIdentifier: ipa.bundleIdentifier,
      developerName,
      localizedDescription: description,
      iconURL,
      versions: [],
      appPermissions: { entitlements: [], privacy: {} },
    });
    appIndex = source.apps.length - 1;
    changes.push(`added new app ${ipa.bundleIdentifier}`);
  }

  const app = source.apps[appIndex];
  if (app.versions === undefined) app.versions = [];
  if (!Array.isArray(app.versions)) throw new AddError(`apps[${appIndex}].versions is not an array.`);

  const downloadURL = expandUrlTemplate(url, ipa);
  const existingIndex = app.versions.findIndex(
    (v) => v && v.version === ipa.version && (v.buildVersion === undefined || v.buildVersion === ipa.buildVersion),
  );
  const existing = existingIndex >= 0 ? app.versions[existingIndex] : undefined;

  const entry = {
    version: ipa.version,
    buildVersion: ipa.buildVersion,
    ...(existing?.marketingVersion !== undefined ? { marketingVersion: existing.marketingVersion } : {}),
    date: date ?? existing?.date ?? now().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...(notes !== undefined
      ? { localizedDescription: notes }
      : existing?.localizedDescription !== undefined ? { localizedDescription: existing.localizedDescription } : {}),
    downloadURL,
    size: ipa.size,
    ...(ipa.sha256 ? { sha256: ipa.sha256 } : {}),
    ...(ipa.minOSVersion ? { minOSVersion: ipa.minOSVersion } : {}),
    ...(existing?.maxOSVersion !== undefined ? { maxOSVersion: existing.maxOSVersion } : {}),
    ...(existing?.assetURLs !== undefined ? { assetURLs: existing.assetURLs } : {}),
  };

  if (existing) {
    app.versions[existingIndex] = entry;
    changes.push(`updated version ${ipa.version} (${ipa.buildVersion}) of ${ipa.bundleIdentifier}`);
  } else {
    app.versions.unshift(entry);
    changes.push(`added version ${ipa.version} (${ipa.buildVersion}) of ${ipa.bundleIdentifier} as the latest release`);
  }

  if (!keepPermissions && (existingIndex <= 0)) {
    const before = JSON.stringify(app.appPermissions ?? null);
    const extraKeys = app.appPermissions && typeof app.appPermissions === 'object' && !Array.isArray(app.appPermissions)
      ? app.appPermissions : {};
    app.appPermissions = { ...extraKeys, entitlements: ipa.entitlements, privacy: ipa.privacy };
    if (JSON.stringify(app.appPermissions) !== before) changes.push('updated appPermissions from the IPA');
  }

  // Keep legacy app-level fields (read by older clients) in sync when the source uses them.
  const latest = app.versions[0];
  if (latest === entry) {
    const legacy = { version: entry.version, versionDate: entry.date, downloadURL: entry.downloadURL, size: entry.size };
    if (notes !== undefined) legacy.versionDescription = notes;
    for (const [key, value] of Object.entries(legacy)) {
      if (app[key] !== undefined && app[key] !== value) {
        app[key] = value;
        changes.push(`synced legacy field ${key}`);
      }
    }
  }

  return { text: stringifyLike(sourceText, source), changes, appIndex };
}

/** Serialize with the same indentation and trailing newline as the original text. */
export function stringifyLike(original, value) {
  const m = /\n([ \t]+)"/.exec(original);
  const indent = m ? m[1] : 2;
  const trailing = /\n\s*$/.test(original) ? '\n' : '';
  return JSON.stringify(value, null, indent) + trailing;
}
