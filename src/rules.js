// Structural checks for an AltStore-format source (also read by Feather, SideStore
// and other sideloading apps). Reference: https://faq.altstore.io/developers/make-a-source

import { AUTOMATIC_ENTITLEMENTS } from './ipa.js';

/**
 * @typedef {'error'|'warning'|'info'} Severity
 * @typedef {{ severity: Severity, rule: string, path: string, message: string }} Issue
 */

export const CATEGORIES = Object.freeze([
  'developer', 'entertainment', 'games', 'lifestyle', 'other', 'photo-video', 'social', 'utilities',
]);

const SOURCE_KEYS = [
  'name', 'identifier', 'subtitle', 'description', 'iconURL', 'headerURL', 'website', 'fediUsername',
  'patreonURL', 'tintColor', 'nsfw', 'featuredApps', 'apps', 'news', 'userInfo', 'sourceURL',
];
const APP_KEYS = [
  'name', 'bundleIdentifier', 'marketplaceID', 'developerName', 'subtitle', 'localizedDescription',
  'iconURL', 'tintColor', 'category', 'screenshots', 'screenshotURLs', 'versions', 'appPermissions',
  'patreon', 'beta', 'version', 'versionDate', 'versionDescription', 'downloadURL', 'size', 'permissions',
];
const VERSION_KEYS = [
  'version', 'buildVersion', 'marketingVersion', 'date', 'localizedDescription', 'downloadURL', 'size',
  'sha256', 'assetURLs', 'minOSVersion', 'maxOSVersion',
];
const NEWS_KEYS = ['title', 'identifier', 'caption', 'date', 'tintColor', 'imageURL', 'notify', 'url', 'appID'];

const HEX_COLOR_RE = /^#?[0-9a-fA-F]{6}$/;
const OS_VERSION_RE = /^\d+(\.\d+){0,2}$/;
const SHA256_RE = /^[0-9a-fA-F]{64}$/;
const ISO_DATE_RE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Validate the structure of a parsed source.
 * @param {any} source
 * @param {{ pal?: boolean }} [options]  pal: require AltStore PAL-only fields (marketplaceID)
 * @returns {Issue[]}
 */
export function lintSource(source, { pal = false } = {}) {
  /** @type {Issue[]} */
  const issues = [];
  const add = (severity, rule, path, message) => issues.push({ severity, rule, path, message });

  if (!isObject(source)) {
    add('error', 'source-not-object', '', 'A source must be a JSON object.');
    return issues;
  }

  checkUnknownKeys(source, SOURCE_KEYS, '', add);
  requireString(source, 'name', '', add, 'source-name-missing', 'The source needs a `name`; it is what users see in their sources list.');
  if (source.identifier === undefined) {
    add('info', 'source-identifier-missing', 'identifier',
      'No `identifier`. Older AltStore releases and some other clients rely on it to tell sources apart; consider adding one in reverse-DNS form (e.g. "com.example.source").');
  } else {
    optionalString(source, 'identifier', '', add);
  }
  for (const key of ['subtitle', 'description', 'fediUsername']) optionalString(source, key, '', add);
  for (const key of ['iconURL', 'headerURL', 'website', 'patreonURL']) optionalUrl(source, key, '', add);
  optionalColor(source, 'tintColor', '', add);
  if (source.nsfw !== undefined && typeof source.nsfw !== 'boolean') {
    add('error', 'type', 'nsfw', '`nsfw` must be true or false.');
  }

  // apps
  const bundleIds = new Map();
  if (source.apps === undefined) {
    add('error', 'source-apps-missing', 'apps', 'The source has no `apps` array.');
  } else if (!Array.isArray(source.apps)) {
    add('error', 'type', 'apps', '`apps` must be an array.');
  } else {
    source.apps.forEach((app, i) => {
      const path = `apps[${i}]`;
      lintApp(app, path, add, { pal });
      if (isObject(app) && typeof app.bundleIdentifier === 'string') {
        if (bundleIds.has(app.bundleIdentifier)) {
          add('error', 'app-duplicate-bundle-id', `${path}.bundleIdentifier`,
            `Bundle identifier "${app.bundleIdentifier}" is already used by apps[${bundleIds.get(app.bundleIdentifier)}]. Each app in a source needs a unique one.`);
        } else {
          bundleIds.set(app.bundleIdentifier, i);
        }
      }
    });
  }

  // featuredApps
  if (source.featuredApps !== undefined) {
    if (!Array.isArray(source.featuredApps) || !source.featuredApps.every((x) => typeof x === 'string')) {
      add('error', 'type', 'featuredApps', '`featuredApps` must be an array of bundle identifiers.');
    } else {
      source.featuredApps.forEach((id, i) => {
        if (Array.isArray(source.apps) && !bundleIds.has(id)) {
          add('warning', 'featured-app-unknown', `featuredApps[${i}]`, `Featured app "${id}" is not an app in this source.`);
        }
      });
      if (source.featuredApps.length > 5) {
        add('info', 'featured-apps-limit', 'featuredApps', 'Only the first five featured apps are shown.');
      }
    }
  }

  // news
  if (source.news !== undefined) {
    if (!Array.isArray(source.news)) {
      add('error', 'type', 'news', '`news` must be an array.');
    } else {
      const ids = new Map();
      source.news.forEach((item, i) => {
        const path = `news[${i}]`;
        if (!isObject(item)) { add('error', 'type', path, 'Each news item must be an object.'); return; }
        checkUnknownKeys(item, NEWS_KEYS, path, add);
        requireString(item, 'title', path, add);
        requireString(item, 'identifier', path, add);
        requireString(item, 'caption', path, add);
        requireDate(item, 'date', path, add);
        optionalColor(item, 'tintColor', path, add);
        optionalUrl(item, 'imageURL', path, add);
        optionalUrl(item, 'url', path, add);
        if (item.notify !== undefined && typeof item.notify !== 'boolean') {
          add('error', 'type', `${path}.notify`, '`notify` must be true or false.');
        }
        if (typeof item.appID === 'string' && Array.isArray(source.apps) && !bundleIds.has(item.appID)) {
          add('warning', 'news-app-unknown', `${path}.appID`, `News item links to "${item.appID}", which is not an app in this source.`);
        }
        if (typeof item.identifier === 'string') {
          if (ids.has(item.identifier)) {
            add('error', 'news-duplicate-identifier', `${path}.identifier`,
              `News identifier "${item.identifier}" is already used by news[${ids.get(item.identifier)}]; identifiers must be unique.`);
          } else {
            ids.set(item.identifier, i);
          }
        }
      });
    }
  }

  return issues;
}

function lintApp(app, path, add, { pal }) {
  if (!isObject(app)) { add('error', 'type', path, 'Each app must be an object.'); return; }
  checkUnknownKeys(app, APP_KEYS, path, add);

  requireString(app, 'name', path, add);
  requireString(app, 'bundleIdentifier', path, add);
  requireString(app, 'developerName', path, add);
  requireString(app, 'localizedDescription', path, add);
  requireUrl(app, 'iconURL', path, add);
  optionalString(app, 'subtitle', path, add);
  optionalColor(app, 'tintColor', path, add);

  if (typeof app.bundleIdentifier === 'string' && !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(app.bundleIdentifier)) {
    add('warning', 'app-bundle-id-format', `${path}.bundleIdentifier`,
      `"${app.bundleIdentifier}" doesn't look like a bundle identifier (letters, digits, hyphens and dots).`);
  }

  if (app.marketplaceID === undefined) {
    if (pal) add('error', 'app-marketplace-id-missing', `${path}.marketplaceID`, 'AltStore PAL apps need a `marketplaceID` (the Apple ID from App Store Connect).');
  } else {
    optionalString(app, 'marketplaceID', path, add);
  }

  if (app.category !== undefined && !CATEGORIES.includes(app.category)) {
    add('error', 'app-category-invalid', `${path}.category`,
      `Category "${app.category}" isn't recognised. Use one of: ${CATEGORIES.join(', ')}.`);
  }

  lintScreenshots(app, path, add);

  if (app.permissions !== undefined && app.appPermissions === undefined) {
    add('warning', 'app-legacy-permissions', `${path}.permissions`,
      'The old `permissions` array has been replaced by `appPermissions` (`entitlements` + `privacy`). Current AltStore versions verify `appPermissions`.');
  }
  lintPermissions(app, path, add);

  // versions
  if (app.versions === undefined && hasLegacyRelease(app)) {
    add('warning', 'app-legacy-format', `${path}.versions`,
      'This app only uses the older single-release fields (`version`, `downloadURL`, `size` on the app) and has no `versions` array. AltStore\'s current docs describe `versions`; add one so newer clients get `buildVersion`, `sha256` and release history (you can keep the old fields for older clients).');
    lintLegacyRelease(app, path, add);
  } else if (app.versions === undefined) {
    add('error', 'app-versions-missing', `${path}.versions`, 'The app has no `versions` array (or older `downloadURL` field), so there is nothing to install.');
  } else if (!Array.isArray(app.versions)) {
    add('error', 'type', `${path}.versions`, '`versions` must be an array.');
  } else if (app.versions.length === 0) {
    add('error', 'app-versions-empty', `${path}.versions`, '`versions` is empty, so there is nothing to install.');
  } else {
    const seen = new Map();
    const tally = { olderWithoutBuild: 0 };
    app.versions.forEach((v, i) => {
      const vPath = `${path}.versions[${i}]`;
      lintVersion(v, vPath, add, i, tally);
      if (isObject(v) && typeof v.version === 'string') {
        const key = `${v.version} (${v.buildVersion ?? '?'})`;
        if (seen.has(key)) {
          add('error', 'version-duplicate', vPath, `Version ${key} is listed twice (also at versions[${seen.get(key)}]).`);
        } else {
          seen.set(key, i);
        }
      }
    });
    if (tally.olderWithoutBuild > 0) {
      add('info', 'version-build-missing-older', `${path}.versions`,
        `${tally.olderWithoutBuild === 1 ? '1 older version has' : `${tally.olderWithoutBuild} older versions have`} no \`buildVersion\`. Only the latest one matters for updates, but filling them in keeps the history accurate.`);
    }
    lintVersionOrder(app.versions, path, add);
    lintLegacyFields(app, path, add);
  }

  if (app.patreon !== undefined) {
    if (!isObject(app.patreon)) {
      add('error', 'type', `${path}.patreon`, '`patreon` must be an object.');
    } else {
      const p = app.patreon;
      if (p.pledge !== undefined && typeof p.pledge !== 'number') add('error', 'type', `${path}.patreon.pledge`, '`pledge` must be a number.');
      if (p.currency !== undefined && !(typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency))) {
        add('error', 'type', `${path}.patreon.currency`, '`currency` must be an ISO 4217 code such as "USD".');
      }
      if (p.tiers !== undefined && !(Array.isArray(p.tiers) && p.tiers.every((t) => typeof t === 'string'))) {
        add('error', 'type', `${path}.patreon.tiers`, '`tiers` must be an array of tier ID strings.');
      }
    }
  }
}

function lintPermissions(app, path, add) {
  const pPath = `${path}.appPermissions`;
  if (app.appPermissions === undefined) {
    add('warning', 'app-permissions-missing', pPath,
      'No `appPermissions`. AltStore 2 compares them with the downloaded app and shows users a warning for anything undeclared. Add `{ "entitlements": [...], "privacy": {...} }` (`altsource-lint add` fills them from the IPA).');
    return;
  }
  const perms = app.appPermissions;
  if (!isObject(perms)) { add('error', 'type', pPath, '`appPermissions` must be an object.'); return; }

  if (perms.entitlements === undefined) {
    add('warning', 'app-entitlements-undeclared', `${pPath}.entitlements`,
      'No `entitlements` list. If the app really has none, declare `"entitlements": []` so it is explicit.');
  } else if (!Array.isArray(perms.entitlements)) {
    add('error', 'type', `${pPath}.entitlements`, '`entitlements` must be an array of entitlement names.');
  } else {
    if (perms.entitlements.some((e) => isObject(e) && typeof e.name === 'string')) {
      add('warning', 'app-permissions-old-format', `${pPath}.entitlements`,
        'Entitlements are written as `{ "name": ... }` objects. AltStore\'s current docs use plain strings, e.g. ["com.apple.security.application-groups"]; some clients may not read the older form.');
    }
    perms.entitlements.forEach((e, i) => {
      const ePath = `${pPath}.entitlements[${i}]`;
      if (isObject(e) && typeof e.name === 'string') {
        // older form, reported once above
      } else if (typeof e !== 'string') {
        add('error', 'type', ePath, 'Entitlements must be strings such as "com.apple.security.application-groups".');
      } else if (AUTOMATIC_ENTITLEMENTS.includes(e)) {
        add('warning', 'entitlement-automatic', ePath, `"${e}" is added automatically and shouldn't be listed.`);
      }
    });
    const dupes = perms.entitlements.filter((e, i) => perms.entitlements.indexOf(e) !== i);
    for (const d of new Set(dupes)) add('warning', 'entitlement-duplicate', `${pPath}.entitlements`, `"${d}" is listed more than once.`);
  }

  if (perms.privacy === undefined) {
    add('warning', 'app-privacy-undeclared', `${pPath}.privacy`,
      'No `privacy` dictionary. If the app asks for no permissions, declare `"privacy": {}` so it is explicit.');
  } else if (Array.isArray(perms.privacy)) {
    add('warning', 'app-permissions-old-format', `${pPath}.privacy`,
      '`privacy` is an array. AltStore\'s current docs use a dictionary of Info.plist keys to descriptions, e.g. { "NSCameraUsageDescription": "Scan QR codes" }; some clients may not read the older form.');
  } else if (!isObject(perms.privacy)) {
    add('error', 'type', `${pPath}.privacy`, '`privacy` must be an object.');
  } else {
    for (const [key, value] of Object.entries(perms.privacy)) {
      if (typeof value !== 'string') {
        add('error', 'type', `${pPath}.privacy.${key}`, `The description for ${key} must be a string.`);
      }
      if (!key.endsWith('UsageDescription')) {
        add('info', 'privacy-key-format', `${pPath}.privacy.${key}`,
          `"${key}" isn't a usage-description key. AltStore's docs only list keys ending in "UsageDescription" here, so this is probably unnecessary.`);
      }
    }
  }
}

function lintScreenshots(app, path, add) {
  const sPath = `${path}.screenshots`;
  if (app.screenshots === undefined) return;
  const checkList = (list, listPath, requireSize) => {
    if (!Array.isArray(list)) { add('error', 'type', listPath, 'Screenshots must be an array.'); return; }
    list.forEach((s, i) => {
      const p = `${listPath}[${i}]`;
      if (typeof s === 'string') {
        if (!isHttpUrl(s)) add('error', 'url-invalid', p, `"${s}" is not a valid http(s) URL.`);
        if (requireSize) add('error', 'screenshot-size-missing', p, 'iPad screenshots must be objects with `imageURL`, `width` and `height`.');
      } else if (isObject(s)) {
        if (!isHttpUrl(s.imageURL)) add('error', 'url-invalid', `${p}.imageURL`, 'Each screenshot object needs a valid `imageURL`.');
        for (const dim of ['width', 'height']) {
          if (s[dim] !== undefined && !(Number.isInteger(s[dim]) && s[dim] > 0)) {
            add('error', 'type', `${p}.${dim}`, `\`${dim}\` must be a positive whole number of pixels.`);
          }
        }
        if (requireSize && (s.width === undefined || s.height === undefined)) {
          add('error', 'screenshot-size-missing', p, 'iPad screenshots need explicit `width` and `height`.');
        }
      } else {
        add('error', 'type', p, 'Each screenshot must be a URL string or an object with `imageURL`.');
      }
    });
  };
  if (Array.isArray(app.screenshots)) {
    checkList(app.screenshots, sPath, false);
  } else if (isObject(app.screenshots)) {
    if (app.screenshots.iphone !== undefined) checkList(app.screenshots.iphone, `${sPath}.iphone`, false);
    if (app.screenshots.ipad !== undefined) checkList(app.screenshots.ipad, `${sPath}.ipad`, true);
  } else {
    add('error', 'type', sPath, '`screenshots` must be an array, or an object with `iphone` / `ipad` arrays.');
  }
}

function lintVersion(v, path, add, index, tally) {
  if (!isObject(v)) { add('error', 'type', path, 'Each version must be an object.'); return; }
  checkUnknownKeys(v, VERSION_KEYS, path, add);
  requireString(v, 'version', path, add, 'version-missing',
    'Missing `version` (the app\'s CFBundleShortVersionString).');
  if (v.buildVersion === undefined) {
    if (index === 0) {
      add('warning', 'version-build-missing', `${path}.buildVersion`,
        'Missing `buildVersion` (the app\'s CFBundleVersion). AltStore\'s docs list it as required and use it to verify the download and to tell builds of the same version apart.');
    } else {
      tally.olderWithoutBuild++;
    }
  } else {
    optionalString(v, 'buildVersion', path, add);
  }
  optionalString(v, 'marketingVersion', path, add);
  optionalString(v, 'localizedDescription', path, add);
  requireDate(v, 'date', path, add);
  requireUrl(v, 'downloadURL', path, add);

  if (v.size === undefined) {
    add('error', 'version-size-missing', `${path}.size`, 'Missing `size` (the .ipa size in bytes).');
  } else if (!(Number.isInteger(v.size) && v.size > 0)) {
    add('error', 'type', `${path}.size`, '`size` must be a positive whole number of bytes (not a string).');
  }

  if (v.sha256 === undefined) {
    if (index === 0) add('info', 'version-sha256-missing', `${path}.sha256`,
      'Add `sha256` so AltStore can verify users get exactly the file you published (`altsource-lint add` computes it).');
  } else if (typeof v.sha256 !== 'string' || !SHA256_RE.test(v.sha256)) {
    add('error', 'version-sha256-invalid', `${path}.sha256`, '`sha256` must be a 64-character hex SHA-256 hash.');
  }

  for (const key of ['minOSVersion', 'maxOSVersion']) {
    if (v[key] !== undefined && !(typeof v[key] === 'string' && OS_VERSION_RE.test(v[key]))) {
      add('error', 'version-os-format', `${path}.${key}`, `\`${key}\` must be a string like "15.0".`);
    }
  }
  if (typeof v.minOSVersion === 'string' && typeof v.maxOSVersion === 'string'
      && compareVersions(v.minOSVersion, v.maxOSVersion) > 0) {
    add('error', 'version-os-range', `${path}.maxOSVersion`, '`maxOSVersion` is lower than `minOSVersion`, so no device can install it.');
  }

  if (v.assetURLs !== undefined) {
    if (!isObject(v.assetURLs)) {
      add('error', 'type', `${path}.assetURLs`, '`assetURLs` must be an object of file names to URLs.');
    } else {
      for (const [k, url] of Object.entries(v.assetURLs)) {
        if (!isHttpUrl(url)) add('error', 'url-invalid', `${path}.assetURLs.${k}`, `Asset URL for "${k}" is not a valid http(s) URL.`);
      }
    }
  }
}

function lintVersionOrder(versions, path, add) {
  // What matters to users is that versions[0] is the newest release: AltStore offers it as the update.
  const first = versions[0];
  if (!isObject(first) || typeof first.version !== 'string') return;
  const firstDate = parseIsoDate(first.date);
  for (let i = 1; i < versions.length; i++) {
    const cur = versions[i];
    if (!isObject(cur) || typeof cur.version !== 'string') continue;
    const cmp = compareVersions(cur.version, first.version);
    const curDate = parseIsoDate(cur.date);
    const sameVersionNewerBuild = cmp === 0 && firstDate !== null && curDate !== null && curDate > firstDate;
    if (cmp > 0 || sameVersionNewerBuild) {
      add('warning', 'version-order', `${path}.versions[0]`,
        `versions[0] is ${first.version}, but versions[${i}] (${cur.version}${sameVersionNewerBuild ? `, dated later` : ''}) looks newer. AltStore treats versions[0] as the latest release, so new releases belong at the start of the array.`);
      return;
    }
  }
}

function lintLegacyFields(app, path, add) {
  const latest = app.versions[0];
  if (!isObject(latest)) return;
  const pairs = [
    ['version', 'version'],
    ['versionDate', 'date'],
    ['downloadURL', 'downloadURL'],
    ['size', 'size'],
  ];
  for (const [legacy, modern] of pairs) {
    if (app[legacy] !== undefined && latest[modern] !== undefined && app[legacy] !== latest[modern]) {
      add('warning', 'app-legacy-field-mismatch', `${path}.${legacy}`,
        `Legacy \`${legacy}\` (${JSON.stringify(app[legacy])}) doesn't match versions[0].${modern} (${JSON.stringify(latest[modern])}). Older clients read the legacy field, so keep them in sync or remove it.`);
    }
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function checkUnknownKeys(obj, known, path, add) {
  for (const key of Object.keys(obj)) {
    if (known.includes(key)) continue;
    const suggestion = closest(key, known);
    if (suggestion) {
      add('warning', 'unknown-key', join(path, key), `Unknown key "${key}". Did you mean "${suggestion}"?`);
    }
  }
}

function requireString(obj, key, path, add, rule = 'missing-field', message) {
  const p = join(path, key);
  if (obj[key] === undefined || obj[key] === null) {
    add('error', rule, p, message ?? `Missing required \`${key}\`.`);
  } else if (typeof obj[key] !== 'string') {
    add('error', 'type', p, `\`${key}\` must be a string.`);
  } else if (obj[key].trim() === '') {
    add('error', 'empty', p, `\`${key}\` is empty.`);
  }
}

function optionalString(obj, key, path, add) {
  if (obj[key] !== undefined && typeof obj[key] !== 'string') {
    add('error', 'type', join(path, key), `\`${key}\` must be a string.`);
  }
}

function requireUrl(obj, key, path, add) {
  if (obj[key] === undefined || obj[key] === null) {
    add('error', 'missing-field', join(path, key), `Missing required \`${key}\`.`);
    return;
  }
  optionalUrl(obj, key, path, add);
}

function optionalUrl(obj, key, path, add) {
  if (obj[key] === undefined) return;
  if (!isHttpUrl(obj[key])) {
    add('error', 'url-invalid', join(path, key), `\`${key}\` must be a full http(s) URL; got ${JSON.stringify(obj[key])}.`);
  }
}

function optionalColor(obj, key, path, add) {
  if (obj[key] === undefined) return;
  if (typeof obj[key] !== 'string' || !HEX_COLOR_RE.test(obj[key])) {
    add('error', 'color-invalid', join(path, key), `\`${key}\` must be a 6-digit hex color like "#5C7AEA"; got ${JSON.stringify(obj[key])}.`);
  }
}

function requireDate(obj, key, path, add) {
  const p = join(path, key);
  if (obj[key] === undefined) {
    add('error', 'missing-field', p, `Missing required \`${key}\` (ISO 8601, e.g. "2026-01-31" or "2026-01-31T12:00:00Z").`);
  } else {
    checkDateValue(obj[key], p, key, add);
  }
}

function checkDateValue(value, p, key, add) {
  if (parseIsoDate(value) === null) {
    add('error', 'date-invalid', p, `\`${key}\` must be an ISO 8601 date such as "2026-01-31" or "2026-01-31T12:00:00Z"; got ${JSON.stringify(value)}.`);
  } else if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
    add('warning', 'date-not-padded', p,
      `\`${key}\` ${JSON.stringify(value)} isn't zero-padded. AltStore reads it, but strict ISO 8601 parsers in other apps may not; write it as ${JSON.stringify(padDate(value))}.`);
  }
}

function padDate(value) {
  return value.replace(/^(\d{4})-(\d{1,2})-(\d{1,2})/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
}

function hasLegacyRelease(app) {
  return app.downloadURL !== undefined || app.version !== undefined;
}

function lintLegacyRelease(app, path, add) {
  requireString(app, 'version', path, add);
  requireUrl(app, 'downloadURL', path, add);
  if (app.versionDate !== undefined) checkDateValue(app.versionDate, join(path, 'versionDate'), 'versionDate', add);
  if (app.size !== undefined && !(Number.isInteger(app.size) && app.size > 0)) {
    add('error', 'type', join(path, 'size'), '`size` must be a positive whole number of bytes (not a string).');
  }
}

/**
 * The single release described by the older app-level fields, shaped like a `versions` entry.
 * @returns {object|null}
 */
export function legacyRelease(app) {
  if (!isObject(app) || Array.isArray(app.versions) || !hasLegacyRelease(app)) return null;
  const v = {};
  if (app.version !== undefined) v.version = app.version;
  if (app.versionDate !== undefined) v.date = app.versionDate;
  if (app.downloadURL !== undefined) v.downloadURL = app.downloadURL;
  if (app.size !== undefined) v.size = app.size;
  if (app.versionDescription !== undefined) v.localizedDescription = app.versionDescription;
  return v;
}

/** Declared entitlement names, accepting both the current (string) and older ({ name }) forms. */
export function declaredEntitlements(perms) {
  if (!isObject(perms) || !Array.isArray(perms.entitlements)) return [];
  return perms.entitlements
    .map((e) => (typeof e === 'string' ? e : isObject(e) && typeof e.name === 'string' ? e.name : null))
    .filter(Boolean);
}

/** Declared privacy keys, accepting both the current (dictionary) and older (array) forms. */
export function declaredPrivacyKeys(perms) {
  if (!isObject(perms)) return [];
  if (isObject(perms.privacy)) return Object.keys(perms.privacy);
  if (Array.isArray(perms.privacy)) {
    return perms.privacy
      .map((p) => (typeof p === 'string' ? p : isObject(p) && typeof p.name === 'string' ? p.name : null))
      .filter(Boolean);
  }
  return [];
}

/** @returns {number|null} epoch ms, or null if not a valid ISO 8601 date */
export function parseIsoDate(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_DATE_RE.exec(value);
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 60) return null;
  const probe = new Date(Date.UTC(Number(y), month - 1, day));
  if (probe.getUTCDate() !== day) return null; // e.g. 2026-02-30
  let iso = padDate(value);
  if (m[4] !== undefined && m[7] === undefined) iso += 'Z';
  if (m[7] && /^[+-]\d{4}$/.test(m[7])) iso = iso.slice(0, -5) + m[7].slice(0, 3) + ':' + m[7].slice(3);
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/**
 * Compare dotted numeric versions ("1.10.2" > "1.9"). Non-numeric parts compare as strings.
 * @returns {number} negative, zero or positive
 */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.\-+_ ]/).filter(Boolean);
  const pb = String(b).replace(/^v/i, '').split(/[.\-+_ ]/).filter(Boolean);
  const isNum = (x) => /^\d+$/.test(x);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined || y === undefined) {
      // One version ran out. Extra zeros don't matter ("1.0" == "1.0.0"), extra numbers make it
      // newer ("1.0.1" > "1.0"), and a text part is a pre-release ("2.0-beta" < "2.0").
      const rest = (x === undefined ? pb : pa).slice(i);
      const sign = x === undefined ? -1 : 1;
      if (rest.every((r) => isNum(r) && Number(r) === 0)) return 0;
      return isNum(rest.find((r) => !(isNum(r) && Number(r) === 0))) ? sign : -sign;
    }
    if (isNum(x) && isNum(y)) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (isNum(x) !== isNum(y)) {
      return isNum(x) ? 1 : -1; // "2.0.1" > "2.0.beta"
    } else if (x.toLowerCase() !== y.toLowerCase()) {
      return x.toLowerCase() < y.toLowerCase() ? -1 : 1;
    }
  }
  return 0;
}

export function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function join(path, key) {
  return path ? `${path}.${key}` : key;
}

function closest(key, candidates) {
  let best = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = levenshtein(key.toLowerCase(), c.toLowerCase());
    if (d < bestDist) { best = c; bestDist = d; }
  }
  const limit = key.length <= 5 ? 1 : 2;
  return bestDist <= limit ? best : null;
}

function levenshtein(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}
