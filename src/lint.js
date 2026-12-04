import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseJsonWithLocations, locate, JsonSyntaxError } from './json.js';
import { lintSource, legacyRelease } from './rules.js';
import { inspectIpa } from './ipa.js';
import { verifyAgainstIpa, matchIpaToSource } from './verify.js';
import { downloadToTemp, fetchText } from './download.js';

/**
 * @typedef {import('./rules.js').Issue & { line?: number, column?: number }} LocatedIssue
 * @typedef {{ file: string, issues: LocatedIssue[], checked: { label: string, appIndex: number, versionIndex: number }[] }} LintResult
 */

/**
 * Lint a source file (or URL), optionally checking it against IPAs.
 * @param {string} file  path or http(s) URL of the source JSON
 * @param {object} [options]
 * @param {string[]} [options.ipas]               local .ipa files to verify against the source
 * @param {'none'|'latest'|'all'} [options.download]  download IPAs from downloadURL and verify them
 * @param {boolean} [options.pal]                 require AltStore PAL fields
 * @param {string[]} [options.ignoreEntitlements]
 * @param {number} [options.maxDownloadBytes]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(msg: string) => void} [options.log]
 * @returns {Promise<LintResult>}
 */
export async function lintSourceFile(file, options = {}) {
  const {
    ipas = [],
    download = 'none',
    pal = false,
    ignoreEntitlements = [],
    maxDownloadBytes,
    fetchImpl,
    log = () => {},
  } = options;

  /** @type {LintResult} */
  const result = { file, issues: [], checked: [] };

  let text;
  try {
    text = /^https?:\/\//i.test(file) ? await fetchText(file, { fetchImpl }) : await readFile(file, 'utf8');
  } catch (err) {
    result.issues.push({ severity: 'error', rule: 'source-unreadable', path: '', message: err.message, line: 1, column: 1 });
    return result;
  }

  let source;
  let locations;
  let relaxations;
  try {
    ({ value: source, locations, relaxations } = parseJsonWithLocations(text, { lenient: true }));
  } catch (err) {
    if (!(err instanceof JsonSyntaxError)) throw err;
    result.issues.push({
      severity: 'error', rule: 'json-syntax', path: '', message: err.reason, line: err.line, column: err.column,
    });
    return result;
  }

  const issues = [...lintSource(source, { pal })];
  const locatedExtras = [];
  for (const r of relaxations) {
    locatedExtras.push({
      severity: 'warning',
      rule: r.kind === 'comment' ? 'json5-comment' : 'json5-trailing-comma',
      path: '',
      message: r.kind === 'comment'
        ? 'Comments are JSON5, not JSON. AltStore 2 accepts them, but apps that read the source as strict JSON may fail to load it.'
        : 'Trailing comma. AltStore 2 accepts it (JSON5), but apps that read the source as strict JSON may fail to load it.',
      line: r.line,
      column: r.column,
    });
  }
  const covered = new Set();

  for (const ipaFile of ipas) {
    const label = basename(ipaFile);
    let ipa;
    try {
      log(`Inspecting ${ipaFile}`);
      ipa = await inspectIpa(ipaFile, { ignoreEntitlements });
    } catch (err) {
      issues.push({ severity: 'error', rule: 'ipa-unreadable', path: '', message: err.message });
      continue;
    }
    const match = matchIpaToSource(source, ipa);
    if (!match) {
      issues.push({
        severity: 'error', rule: 'ipa-app-not-in-source', path: 'apps',
        message: `${label} is ${ipa.bundleIdentifier}, which has no app (with versions) in this source.`,
      });
      continue;
    }
    if (!match.exact) {
      const latest = source.apps[match.appIndex].versions[0] ?? {};
      issues.push({
        severity: 'error', rule: 'ipa-version-not-listed', path: `apps[${match.appIndex}].versions`,
        message: `${label} is ${ipa.version} (${ipa.buildVersion}) but the source doesn't list that version (latest is ${latest.version} (${latest.buildVersion ?? '?'})). Run \`altsource-lint add\` to add it.`,
      });
      continue;
    }
    covered.add(`${match.appIndex}:${match.versionIndex}`);
    result.checked.push({ label, appIndex: match.appIndex, versionIndex: match.versionIndex });
    issues.push(...verifyAgainstIpa({ app: source.apps[match.appIndex], ...match, ipa, label }));
  }

  if (download !== 'none' && source && Array.isArray(source.apps)) {
    for (const [appIndex, app] of source.apps.entries()) {
      if (!app || typeof app !== 'object') continue;
      if (typeof app.marketplaceID === 'string') {
        // AltStore PAL apps download an ADP (manifest + variants), not a single .ipa.
        issues.push({
          severity: 'info', rule: 'download-skipped-pal', path: `apps[${appIndex}].marketplaceID`,
          message: 'This is an AltStore PAL app, distributed as an ADP rather than an .ipa, so its downloads were not checked.',
        });
        continue;
      }
      const legacy = legacyRelease(app);
      if (!legacy && !Array.isArray(app.versions)) continue;
      const indexes = legacy ? [-1] : download === 'all' ? app.versions.map((_, i) => i) : app.versions.length ? [0] : [];
      for (const versionIndex of indexes) {
        const v = versionIndex < 0 ? legacy : app.versions[versionIndex];
        if (!v || typeof v.downloadURL !== 'string' || covered.has(`${appIndex}:${versionIndex}`)) continue;
        const label = v.downloadURL;
        const path = versionIndex < 0 ? `apps[${appIndex}].downloadURL` : `apps[${appIndex}].versions[${versionIndex}].downloadURL`;
        let dl;
        try {
          log(`Downloading ${label}`);
          dl = await downloadToTemp(label, { maxBytes: maxDownloadBytes, fetchImpl });
        } catch (err) {
          issues.push({ severity: 'error', rule: 'download-failed', path, message: err.message });
          continue;
        }
        try {
          const ipa = await inspectIpa(dl.file, { ignoreEntitlements });
          result.checked.push({ label, appIndex, versionIndex });
          issues.push(...verifyAgainstIpa({ app, appIndex, versionIndex, ipa, label: 'the downloaded IPA' }));
        } catch (err) {
          issues.push({ severity: 'error', rule: 'ipa-unreadable', path, message: `The file at downloadURL isn't a readable IPA: ${err.message}` });
        } finally {
          await dl.cleanup();
        }
      }
    }
  }

  const order = { error: 0, warning: 1, info: 2 };
  result.issues = issues
    .map((issue) => ({ ...issue, ...locate(locations, issue.path) }))
    .concat(locatedExtras)
    .sort((a, b) => a.line - b.line || a.column - b.column || order[a.severity] - order[b.severity]);
  return result;
}

/**
 * @param {LintResult[]} results
 */
export function countIssues(results) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const r of results) for (const i of r.issues) counts[i.severity]++;
  return counts;
}
