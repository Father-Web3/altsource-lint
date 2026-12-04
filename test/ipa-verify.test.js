import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { inspectIpa } from '../src/ipa.js';
import { lintSourceFile } from '../src/lint.js';
import { makeIpa, tempFile, goodSource } from './helpers/fixtures.js';

async function sourceMatching(ipaFile, mutate = () => {}) {
  const ipa = await inspectIpa(ipaFile);
  const src = goodSource();
  src.apps[0].versions[0].size = ipa.size;
  src.apps[0].versions[0].sha256 = ipa.sha256;
  mutate(src, ipa);
  return tempFile('source.json', `${JSON.stringify(src, null, 2)}\n`);
}

test('inspectIpa reads metadata, entitlements and privacy keys', async () => {
  const file = await makeIpa({
    extensions: [
      { name: 'Share', entitlements: { 'com.apple.security.application-groups': ['g'], 'com.apple.developer.siri': true }, privacy: { NSPhotoLibraryUsageDescription: 'Pick photos' } },
      { name: 'Widget', signed: false },
    ],
  });
  const ipa = await inspectIpa(file);
  assert.equal(ipa.bundleIdentifier, 'com.example.demo');
  assert.equal(ipa.version, '1.2.0');
  assert.equal(ipa.buildVersion, '42');
  assert.equal(ipa.minOSVersion, '15.0');
  assert.match(ipa.sha256, /^[0-9a-f]{64}$/);
  // application-identifier is added by the signer, so it is dropped
  assert.deepEqual(ipa.entitlements, ['com.apple.developer.siri', 'com.apple.security.application-groups']);
  assert.deepEqual(ipa.privacy, { NSCameraUsageDescription: 'Scan QR codes', NSPhotoLibraryUsageDescription: 'Pick photos' });
  assert.deepEqual(ipa.extensions.map((e) => e.path), ['Payload/Demo.app/PlugIns/Share.appex', 'Payload/Demo.app/PlugIns/Widget.appex']);
  assert.equal(ipa.signed, false);
  assert.ok(ipa.notes.some((n) => n.includes('Widget.appex') && n.includes('not code-signed')));
});

test('inspectIpa handles a binary Info.plist', async () => {
  const binaryInfoPlist = await readFile(new URL('./fixtures/info-binary.plist', import.meta.url));
  const file = await makeIpa({ name: 'App', binaryInfoPlist });
  const ipa = await inspectIpa(file);
  assert.equal(ipa.bundleIdentifier, 'com.example.App');
  assert.equal(ipa.buildVersion, '45');
  assert.deepEqual(Object.keys(ipa.privacy), ['NSCameraUsageDescription']);
});

test('inspectIpa rejects files that are not IPAs', async () => {
  const file = await tempFile('fake.ipa', 'nope');
  await assert.rejects(inspectIpa(file), /not a valid \.ipa/);
});

test('a source that matches its IPA is clean', async () => {
  const ipaFile = await makeIpa();
  const sourceFile = await sourceMatching(ipaFile);
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.deepEqual(result.issues.filter((i) => i.severity !== 'info'), []);
  assert.deepEqual(result.checked, [{ label: 'Demo.ipa', appIndex: 0, versionIndex: 0 }]);
});

test('mismatches between the source and the IPA are reported on the right lines', async () => {
  const ipaFile = await makeIpa({
    entitlements: { 'com.apple.security.application-groups': ['g'], 'keychain-access-groups': ['k'] },
    privacy: { NSCameraUsageDescription: 'x', NSMicrophoneUsageDescription: 'y' },
  });
  const sourceFile = await sourceMatching(ipaFile, (src) => {
    const v = src.apps[0].versions[0];
    v.buildVersion = '41';
    v.size += 1;
    v.sha256 = 'b'.repeat(64);
    v.minOSVersion = '14.0';
    src.apps[0].appPermissions.entitlements.push('com.apple.developer.healthkit');
    src.apps[0].appPermissions.privacy.NSLocationWhenInUseUsageDescription = 'z';
  });
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  const byRule = Object.fromEntries(result.issues.map((i) => [i.rule, i]));
  assert.equal(byRule['ipa-build-mismatch'].severity, 'error');
  assert.equal(byRule['ipa-sha256-mismatch'].severity, 'error');
  assert.equal(byRule['ipa-size-mismatch'].severity, 'warning');
  assert.equal(byRule['ipa-min-os-mismatch'].severity, 'warning');
  assert.match(byRule['ipa-entitlements-undeclared'].message, /keychain-access-groups/);
  assert.match(byRule['ipa-entitlements-unused'].message, /healthkit/);
  assert.match(byRule['ipa-privacy-undeclared'].message, /NSMicrophoneUsageDescription/);
  assert.match(byRule['ipa-privacy-unused'].message, /NSLocationWhenInUseUsageDescription/);

  const text = await readFile(sourceFile, 'utf8');
  const lineOf = (needle) => text.split('\n').findIndex((l) => l.includes(needle)) + 1;
  assert.equal(byRule['ipa-build-mismatch'].line, lineOf('"buildVersion": "41"'));
  assert.equal(byRule['ipa-sha256-mismatch'].line, lineOf('"sha256"'));
});

test('privacy keys that exist in Info.plist are not called unused', async () => {
  const ipaFile = await makeIpa({ extraInfo: { UIBackgroundModes: ['audio'] } });
  const sourceFile = await sourceMatching(ipaFile, (src) => {
    src.apps[0].appPermissions.privacy.UIBackgroundModes = 'audio';
  });
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.equal(result.issues.find((i) => i.rule === 'ipa-privacy-unused'), undefined);
  assert.equal(result.issues.find((i) => i.rule === 'privacy-key-format').severity, 'info');
});

test('an IPA whose version is not in the source', async () => {
  const ipaFile = await makeIpa({ version: '1.3.0', buildVersion: '50' });
  const sourceFile = await sourceMatching(ipaFile);
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  const issue = result.issues.find((i) => i.rule === 'ipa-version-not-listed');
  assert.equal(issue.severity, 'error');
  assert.match(issue.message, /1\.3\.0 \(50\).*latest is 1\.2\.0 \(42\)/);
});

test('an IPA for an app that is not in the source', async () => {
  const ipaFile = await makeIpa({ bundleIdentifier: 'com.other.app' });
  const sourceFile = await sourceMatching(ipaFile);
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.equal(result.issues.find((i) => i.rule === 'ipa-app-not-in-source').severity, 'error');
});

test('older versions are matched by version and skip permission checks', async () => {
  const ipaFile = await makeIpa({ version: '1.1.0', buildVersion: '40', entitlements: { 'com.apple.developer.siri': true } });
  const ipa = await inspectIpa(ipaFile);
  const sourceFile = await sourceMatching(ipaFile, (src) => {
    src.apps[0].versions[1].size = ipa.size;
  });
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.deepEqual(result.checked, [{ label: 'Demo.ipa', appIndex: 0, versionIndex: 1 }]);
  assert.equal(result.issues.find((i) => i.rule.startsWith('ipa-entitlements')), undefined);
});

test('--download fetches downloadURL and reports dead links', async () => {
  const ipaFile = await makeIpa();
  const ipaBytes = await readFile(ipaFile);
  const sourceFile = await sourceMatching(ipaFile);
  const fetchImpl = async (url) => {
    if (url === 'https://example.com/Demo-1.2.0.ipa') return new Response(ipaBytes, { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const latest = await lintSourceFile(sourceFile, { download: 'latest', fetchImpl });
  assert.deepEqual(latest.checked.map((c) => c.versionIndex), [0]);
  assert.deepEqual(latest.issues.filter((i) => i.severity !== 'info'), []);

  const all = await lintSourceFile(sourceFile, { download: 'all', fetchImpl });
  const dead = all.issues.find((i) => i.rule === 'download-failed');
  assert.equal(dead.path, 'apps[0].versions[1].downloadURL');
  assert.match(dead.message, /HTTP 404/);
});

test('--download refuses files over the size limit', async () => {
  const sourceFile = await tempFile('source.json', JSON.stringify(goodSource()));
  const fetchImpl = async () => new Response(new Uint8Array(5000), { status: 200 });
  const result = await lintSourceFile(sourceFile, { download: 'latest', fetchImpl, maxDownloadBytes: 1000 });
  assert.match(result.issues.find((i) => i.rule === 'download-failed').message, /limit/);
});

test('invalid JSON is a single located error; JSON5 extras are warnings', async () => {
  const broken = await tempFile('broken.json', '{\n  "name": "x"\n  "apps": []\n}\n');
  const r1 = await lintSourceFile(broken);
  assert.equal(r1.issues.length, 1);
  assert.equal(r1.issues[0].rule, 'json-syntax');
  assert.equal(r1.issues[0].line, 3);

  const json5 = await tempFile('json5.json', JSON.stringify(goodSource(), null, 2).replace(/"Bug fixes\."/, '"Bug fixes.", // note').replace(/\n\s*\]\n\}$/, ',\n  ]\n}'));
  const r2 = await lintSourceFile(json5);
  const kinds = r2.issues.filter((i) => i.rule.startsWith('json5-')).map((i) => i.rule);
  assert.ok(kinds.includes('json5-comment'));
  assert.ok(r2.issues.every((i) => i.severity !== 'error'));
});

test('unreadable source file', async () => {
  const result = await lintSourceFile('/definitely/not/here.json');
  assert.equal(result.issues[0].rule, 'source-unreadable');
});

test('writing a source does not depend on the IPA staying around', async () => {
  // Regression guard: lintSourceFile must not keep files open after returning.
  const ipaFile = await makeIpa();
  const sourceFile = await sourceMatching(ipaFile);
  await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  await writeFile(ipaFile, 'replaced');
});

test('older single-release apps are still verified against the IPA', async () => {
  const ipaFile = await makeIpa();
  const ipa = await inspectIpa(ipaFile);
  const src = goodSource();
  const app = src.apps[0];
  Object.assign(app, { version: 'v1.2.0', versionDate: '2026-11-30', downloadURL: 'https://example.com/Demo.ipa', size: ipa.size + 5 });
  delete app.versions;
  const sourceFile = await tempFile('legacy.json', JSON.stringify(src, null, 2));
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.deepEqual(result.checked, [{ label: 'Demo.ipa', appIndex: 0, versionIndex: -1 }]);
  const rules = result.issues.map((i) => i.rule);
  assert.ok(rules.includes('ipa-version-mismatch'), 'v-prefixed version does not match CFBundleShortVersionString');
  assert.ok(rules.includes('ipa-size-mismatch'));
  assert.equal(result.issues.find((i) => i.rule === 'ipa-size-mismatch').path, 'apps[0].size');

  const bytes = await readFile(ipaFile);
  const fetched = [];
  const viaDownload = await lintSourceFile(sourceFile, { download: 'latest', fetchImpl: async (u) => { fetched.push(u); return new Response(bytes); } });
  assert.deepEqual(fetched, ['https://example.com/Demo.ipa']);
  assert.ok(viaDownload.issues.some((i) => i.rule === 'ipa-version-mismatch'));
});

test('older appPermissions forms are understood when comparing with the IPA', async () => {
  const ipaFile = await makeIpa();
  const sourceFile = await sourceMatching(ipaFile, (src) => {
    src.apps[0].appPermissions = {
      entitlements: [{ name: 'com.apple.security.application-groups' }],
      privacy: [{ name: 'NSCameraUsageDescription', usageDescription: 'Scan QR codes' }],
    };
  });
  const result = await lintSourceFile(sourceFile, { ipas: [ipaFile] });
  assert.equal(result.issues.filter((i) => i.rule.startsWith('ipa-entitlements') || i.rule.startsWith('ipa-privacy')).length, 0);
});

test('AltStore PAL apps are not downloaded as IPAs', async () => {
  const src = goodSource();
  src.apps[0].marketplaceID = '1234567890';
  const sourceFile = await tempFile('pal.json', JSON.stringify(src, null, 2));
  let calls = 0;
  const result = await lintSourceFile(sourceFile, { download: 'all', fetchImpl: async () => { calls++; return new Response('{}'); } });
  assert.equal(calls, 0);
  assert.equal(result.issues.find((i) => i.rule === 'download-skipped-pal').severity, 'info');
  assert.equal(result.issues.filter((i) => i.severity === 'error').length, 0);
});
