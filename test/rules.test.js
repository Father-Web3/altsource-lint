import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintSource, compareVersions, parseIsoDate } from '../src/rules.js';
import { goodSource } from './helpers/fixtures.js';

const rules = (issues, severity) => issues.filter((i) => !severity || i.severity === severity).map((i) => i.rule);
const find = (issues, rule) => issues.find((i) => i.rule === rule);

test('a complete source has no errors or warnings', () => {
  const issues = lintSource(goodSource());
  assert.deepEqual(issues.filter((i) => i.severity !== 'info'), []);
});

test('missing required fields are errors with paths', () => {
  const src = goodSource();
  delete src.name;
  delete src.apps[0].developerName;
  delete src.apps[0].versions[0].downloadURL;
  const issues = lintSource(src);
  assert.deepEqual(
    issues.filter((i) => i.severity === 'error').map((i) => i.path).sort(),
    ['apps[0].developerName', 'apps[0].versions[0].downloadURL', 'name'],
  );
});

test('buildVersion: warning for the latest version, one summary for older ones', () => {
  const src = goodSource();
  delete src.apps[0].versions[0].buildVersion;
  delete src.apps[0].versions[1].buildVersion;
  const issues = lintSource(src);
  assert.equal(find(issues, 'version-build-missing').severity, 'warning');
  assert.equal(find(issues, 'version-build-missing').path, 'apps[0].versions[0].buildVersion');
  assert.equal(find(issues, 'version-build-missing-older').severity, 'info');
  assert.equal(issues.filter((i) => i.rule === 'version-build-missing').length, 1);
});

test('type and format problems', () => {
  const src = goodSource();
  src.tintColor = 'purple';
  src.apps[0].category = 'tools';
  src.apps[0].versions[0].size = '1000';
  src.apps[0].versions[0].date = '2026-2-30';
  src.apps[0].versions[0].sha256 = 'abc';
  src.apps[0].versions[0].minOSVersion = 15;
  src.apps[0].iconURL = 'icon.png';
  const issues = lintSource(src);
  assert.deepEqual(rules(issues, 'error').sort(), [
    'app-category-invalid', 'color-invalid', 'date-invalid', 'type', 'url-invalid', 'version-os-format', 'version-sha256-invalid',
  ].sort());
});

test('duplicates: bundle identifiers, news identifiers and versions', () => {
  const src = goodSource();
  src.apps.push(structuredClone(src.apps[0]));
  src.apps[0].versions.push(structuredClone(src.apps[0].versions[1]));
  src.news.push(structuredClone(src.news[0]));
  const r = rules(lintSource(src), 'error');
  assert.ok(r.includes('app-duplicate-bundle-id'));
  assert.ok(r.includes('news-duplicate-identifier'));
  assert.ok(r.includes('version-duplicate'));
});

test('versions out of order are flagged once', () => {
  const src = goodSource();
  src.apps[0].versions.reverse();
  const issues = lintSource(src).filter((i) => i.rule === 'version-order');
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /versions\[0\] as the latest/);
});

test('typos in keys get a suggestion; custom keys are left alone', () => {
  const src = goodSource();
  src.apps[0].bundleIdentifer = 'x';
  src.apps[0].myCustomThing = true;
  const issues = lintSource(src).filter((i) => i.rule === 'unknown-key');
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /Did you mean "bundleIdentifier"/);
});

test('appPermissions checks', () => {
  const src = goodSource();
  src.apps[0].appPermissions = {
    entitlements: ['application-identifier', 'x', 'x'],
    privacy: { NSCameraUsageDescription: 1, UIBackgroundModes: 'audio' },
  };
  const issues = lintSource(src);
  assert.ok(find(issues, 'entitlement-automatic'));
  assert.ok(find(issues, 'entitlement-duplicate'));
  assert.equal(find(issues, 'type').path, 'apps[0].appPermissions.privacy.NSCameraUsageDescription');
  assert.equal(find(issues, 'privacy-key-format').severity, 'info');

  delete src.apps[0].appPermissions;
  assert.equal(find(lintSource(src), 'app-permissions-missing').severity, 'warning');
});

test('legacy app-level fields must match versions[0]', () => {
  const src = goodSource();
  src.apps[0].version = '1.0.0';
  src.apps[0].size = 1000;
  const issues = lintSource(src).filter((i) => i.rule === 'app-legacy-field-mismatch');
  assert.deepEqual(issues.map((i) => i.path), ['apps[0].version']);
});

test('screenshots: iPad entries need sizes', () => {
  const src = goodSource();
  src.apps[0].screenshots = {
    iphone: ['https://example.com/1.png', { imageURL: 'https://example.com/2.png', width: 393, height: 852 }],
    ipad: [{ imageURL: 'https://example.com/3.png' }, 'https://example.com/4.png'],
  };
  const issues = lintSource(src).filter((i) => i.rule === 'screenshot-size-missing');
  assert.deepEqual(issues.map((i) => i.path), ['apps[0].screenshots.ipad[0]', 'apps[0].screenshots.ipad[1]']);
});

test('news and featuredApps must point at real apps', () => {
  const src = goodSource({ featuredApps: ['com.example.demo', 'com.example.gone'] });
  src.news[0].appID = 'com.example.missing';
  const r = rules(lintSource(src), 'warning');
  assert.ok(r.includes('featured-app-unknown'));
  assert.ok(r.includes('news-app-unknown'));
});

test('--pal requires marketplaceID', () => {
  assert.equal(find(lintSource(goodSource()), 'app-marketplace-id-missing'), undefined);
  assert.equal(find(lintSource(goodSource(), { pal: true }), 'app-marketplace-id-missing').severity, 'error');
});

test('non-object input', () => {
  assert.equal(lintSource([])[0].rule, 'source-not-object');
});

test('compareVersions', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('2.0', '2.0.1') < 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
});

test('parseIsoDate', () => {
  for (const ok of ['2026-01-31', '2026-01-31T12:00:00Z', '2026-01-31T12:00:00-06:00', '2026-01-31T12:00:00.123+0530', '2026-01-31T12:00']) {
    assert.notEqual(parseIsoDate(ok), null, ok);
  }
  for (const bad of ['2026-1-31', '2026-02-30', '31/01/2026', 'yesterday', 20260131]) {
    assert.equal(parseIsoDate(bad), null, String(bad));
  }
  assert.equal(parseIsoDate('2026-01-31T12:00:00-06:00'), Date.UTC(2026, 0, 31, 18));
});
