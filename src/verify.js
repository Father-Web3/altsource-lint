// Compare a source's app/version entry with the real .ipa — the same checks
// AltStore performs after downloading, so mismatches surface before users see them.

import { legacyRelease, declaredEntitlements, declaredPrivacyKeys } from './rules.js';

/**
 * @typedef {import('./rules.js').Issue} Issue
 * @typedef {import('./ipa.js').IpaInfo} IpaInfo
 */

/**
 * @param {object} params
 * @param {any} params.app            the app object from the source
 * @param {number} params.appIndex
 * @param {number} params.versionIndex  index into app.versions the IPA belongs to,
 *   or -1 for an app that only has the older app-level release fields
 * @param {IpaInfo} params.ipa
 * @param {string} params.label         how to refer to the IPA in messages (file name or URL)
 * @returns {Issue[]}
 */
export function verifyAgainstIpa({ app, appIndex, versionIndex, ipa, label }) {
  /** @type {Issue[]} */
  const issues = [];
  const add = (severity, rule, path, message) => issues.push({ severity, rule, path, message });
  const appPath = `apps[${appIndex}]`;
  const vPath = versionIndex < 0 ? appPath : `${appPath}.versions[${versionIndex}]`;
  const v = versionIndex < 0 ? legacyRelease(app) ?? {} : app.versions[versionIndex];

  if (app.bundleIdentifier !== ipa.bundleIdentifier) {
    add('error', 'ipa-bundle-id-mismatch', `${appPath}.bundleIdentifier`,
      `Source says "${app.bundleIdentifier}" but ${label} is "${ipa.bundleIdentifier}". AltStore will refuse the install.`);
  }
  if (v.version !== ipa.version) {
    add('error', 'ipa-version-mismatch', `${vPath}.version`,
      `Source says version "${v.version}" but ${label} is "${ipa.version}" (CFBundleShortVersionString).`);
  }
  if (v.buildVersion === undefined && versionIndex < 0) {
    add('info', 'ipa-build-suggestion', `${appPath}.versions`,
      `${label} has build "${ipa.buildVersion}". A \`versions\` entry with "buildVersion": "${ipa.buildVersion}" lets AltStore verify it.`);
  } else if (v.buildVersion === undefined) {
    // The structural rules already flag the missing field as an error; this adds the exact fix.
    add('info', 'ipa-build-suggestion', `${vPath}.buildVersion`,
      `${label} has build "${ipa.buildVersion}": add "buildVersion": "${ipa.buildVersion}".`);
  } else if (v.buildVersion !== ipa.buildVersion) {
    add('error', 'ipa-build-mismatch', `${vPath}.buildVersion`,
      `Source says build "${v.buildVersion}" but ${label} is "${ipa.buildVersion}" (CFBundleVersion).`);
  }
  if (v.size !== undefined && v.size !== ipa.size) {
    add('warning', 'ipa-size-mismatch', `${vPath}.size`,
      `Source says ${v.size} bytes but ${label} is ${ipa.size} bytes. The file was probably replaced without updating the source.`);
  }
  if (typeof v.sha256 === 'string' && ipa.sha256 && v.sha256.toLowerCase() !== ipa.sha256) {
    add('error', 'ipa-sha256-mismatch', `${vPath}.sha256`,
      `SHA-256 doesn't match ${label} (${ipa.sha256}). AltStore will reject the download.`);
  }
  if (ipa.minOSVersion && versionIndex >= 0) {
    if (v.minOSVersion === undefined) {
      add('info', 'ipa-min-os-undeclared', `${vPath}.minOSVersion`,
        `${label} requires iOS ${ipa.minOSVersion}. Add "minOSVersion": "${ipa.minOSVersion}" so devices that can't run it aren't offered the update.`);
    } else if (v.minOSVersion !== ipa.minOSVersion) {
      add('warning', 'ipa-min-os-mismatch', `${vPath}.minOSVersion`,
        `Source says minOSVersion "${v.minOSVersion}" but ${label} declares MinimumOSVersion "${ipa.minOSVersion}".`);
    }
  }

  // appPermissions describe the app as a whole, so only compare them for the latest version.
  if (versionIndex <= 0) issues.push(...comparePermissions(app, appPath, ipa, label));

  for (const note of ipa.notes) add('info', 'ipa-note', vPath, `${label}: ${note}`);
  return issues;
}

function comparePermissions(app, appPath, ipa, label) {
  const issues = [];
  const add = (severity, rule, path, message) => issues.push({ severity, rule, path, message });
  const perms = app.appPermissions;
  if (perms === undefined || perms === null || typeof perms !== 'object' || Array.isArray(perms)) {
    // Structural rules already report the missing/invalid object; give the exact fix.
    add('info', 'ipa-permissions-suggestion', `${appPath}.appPermissions`,
      `${label} needs: ${JSON.stringify({ entitlements: ipa.entitlements, privacy: ipa.privacy })}`);
    return issues;
  }

  const pPath = `${appPath}.appPermissions`;
  if (Array.isArray(perms.entitlements) || perms.entitlements === undefined) {
    const declared = new Set(declaredEntitlements(perms));
    const missing = ipa.entitlements.filter((e) => !declared.has(e));
    const extra = [...declared].filter((e) => !ipa.entitlements.includes(e)
      && e !== 'application-identifier' && e !== 'com.apple.developer.team-identifier');
    if (missing.length) {
      add('error', 'ipa-entitlements-undeclared', `${pPath}.entitlements`,
        `${label} uses entitlements the source doesn't declare: ${missing.join(', ')}. AltStore will warn users or refuse to install.`);
    }
    if (extra.length) {
      add('warning', 'ipa-entitlements-unused', `${pPath}.entitlements`,
        `Declared but not used by ${label}: ${extra.join(', ')}.`);
    }
  }

  const privacyReadable = perms.privacy === undefined || (perms.privacy && typeof perms.privacy === 'object');
  if (privacyReadable) {
    const declaredKeys = new Set(declaredPrivacyKeys(perms));
    const appKeys = new Set(Object.keys(ipa.app.privacy));
    const missingApp = [];
    const missingExt = [];
    for (const key of Object.keys(ipa.privacy)) {
      if (declaredKeys.has(key)) continue;
      (appKeys.has(key) ? missingApp : missingExt).push(key);
    }
    // Keys that exist in an Info.plist (even if they aren't usage descriptions) aren't "unused".
    const infoKeys = new Set([ipa.app, ...ipa.extensions].flatMap((b) => b.infoKeys ?? []));
    const extra = [...declaredKeys].filter((k) => !Object.prototype.hasOwnProperty.call(ipa.privacy, k) && !infoKeys.has(k));
    if (missingApp.length) {
      add('error', 'ipa-privacy-undeclared', `${pPath}.privacy`,
        `${label} asks for permissions the source doesn't declare: ${missingApp.join(', ')}.`);
    }
    if (missingExt.length) {
      add('warning', 'ipa-privacy-undeclared-extension', `${pPath}.privacy`,
        `App extensions in ${label} declare usage descriptions the source doesn't list: ${missingExt.join(', ')}.`);
    }
    if (extra.length) {
      add('warning', 'ipa-privacy-unused', `${pPath}.privacy`,
        `Declared but not in ${label}'s Info.plist: ${extra.join(', ')}.`);
    }
  }
  return issues;
}

/**
 * Find which app/version in a source an inspected IPA belongs to.
 * @param {any} source
 * @param {IpaInfo} ipa
 * @returns {{ appIndex: number, versionIndex: number, exact: boolean } | null}
 */
export function matchIpaToSource(source, ipa) {
  if (!source || !Array.isArray(source.apps)) return null;
  const appIndex = source.apps.findIndex((a) => a && a.bundleIdentifier === ipa.bundleIdentifier);
  if (appIndex < 0) return null;
  // An app with only the older single-release fields has exactly one release to compare.
  if (legacyRelease(source.apps[appIndex])) return { appIndex, versionIndex: -1, exact: true };
  const versions = Array.isArray(source.apps[appIndex].versions) ? source.apps[appIndex].versions : [];
  if (versions.length === 0) return null;
  let versionIndex = versions.findIndex((v) => v && v.version === ipa.version && v.buildVersion === ipa.buildVersion);
  if (versionIndex < 0) versionIndex = versions.findIndex((v) => v && v.version === ipa.version);
  if (versionIndex >= 0) return { appIndex, versionIndex, exact: true };
  return { appIndex, versionIndex: 0, exact: false };
}
