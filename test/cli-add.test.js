import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, appendFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';
import { addVersionToSource, expandUrlTemplate, AddError } from '../src/add.js';
import { inspectIpa } from '../src/ipa.js';
import { lintSourceFile } from '../src/lint.js';
import { makeIpa, tempFile, goodSource } from './helpers/fixtures.js';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/altsource-lint.js', import.meta.url));
const ACTION = fileURLToPath(new URL('../src/action.js', import.meta.url));

function captureIo() {
  const out = [];
  const err = [];
  return { io: { stdout: (s) => out.push(s), stderr: (s) => err.push(s), color: false }, out, err };
}

test('add: inserts a new release first and fills every verified field', async () => {
  const ipa = await inspectIpa(await makeIpa({ version: '1.3.0', buildVersion: '50' }));
  const before = `${JSON.stringify(goodSource(), null, 4)}\n`;
  const { text, changes } = addVersionToSource(before, ipa, {
    url: 'https://example.com/releases/v{version}/Demo.ipa',
    notes: 'New stuff',
    now: () => new Date('2026-12-01T10:00:00.000Z'),
  });
  const after = JSON.parse(text);
  const v = after.apps[0].versions[0];
  assert.deepEqual(v, {
    version: '1.3.0',
    buildVersion: '50',
    date: '2026-12-01T10:00:00Z',
    localizedDescription: 'New stuff',
    downloadURL: 'https://example.com/releases/v1.3.0/Demo.ipa',
    size: ipa.size,
    sha256: ipa.sha256,
    minOSVersion: '15.0',
  });
  assert.equal(after.apps[0].versions.length, 3);
  assert.deepEqual(after.apps[0].appPermissions, { entitlements: ipa.entitlements, privacy: ipa.privacy });
  assert.ok(text.startsWith('{\n    "name"'), 'keeps 4-space indentation');
  assert.ok(text.endsWith('}\n'), 'keeps trailing newline');
  assert.ok(changes.some((c) => c.includes('as the latest release')));
});

test('add: the result passes lint against the same IPA', async () => {
  const ipaFile = await makeIpa({ version: '1.3.0', buildVersion: '50' });
  const ipa = await inspectIpa(ipaFile);
  const { text } = addVersionToSource(JSON.stringify(goodSource()), ipa, { url: 'https://example.com/Demo.ipa' });
  const file = await tempFile('source.json', text);
  const result = await lintSourceFile(file, { ipas: [ipaFile] });
  assert.deepEqual(result.issues.filter((i) => i.severity !== 'info'), []);
});

test('add: re-adding the same build updates it in place and syncs legacy fields', async () => {
  const ipa = await inspectIpa(await makeIpa());
  const src = goodSource();
  src.apps[0].version = '1.2.0';
  src.apps[0].size = 1000;
  const { text, changes } = addVersionToSource(JSON.stringify(src), ipa, { url: 'https://example.com/Demo.ipa' });
  const after = JSON.parse(text);
  assert.equal(after.apps[0].versions.length, 2);
  assert.equal(after.apps[0].versions[0].date, '2026-11-30T12:00:00Z', 'keeps the original date');
  assert.equal(after.apps[0].versions[0].localizedDescription, 'Bug fixes.', 'keeps the original notes');
  assert.equal(after.apps[0].size, ipa.size);
  assert.ok(changes.includes('synced legacy field size'));
});

test('add: a new app needs developer, description and icon', async () => {
  const ipa = await inspectIpa(await makeIpa({ bundleIdentifier: 'com.example.new', name: 'Newbie' }));
  assert.throws(
    () => addVersionToSource(JSON.stringify(goodSource()), ipa, { url: 'https://example.com/a.ipa' }),
    (err) => err instanceof AddError && /--developer, --description, --icon/.test(err.message),
  );
  const { text } = addVersionToSource(JSON.stringify(goodSource()), ipa, {
    url: 'https://example.com/a.ipa', developerName: 'Me', description: 'Desc', iconURL: 'https://example.com/i.png',
  });
  const app = JSON.parse(text).apps[1];
  assert.equal(app.name, 'Newbie');
  assert.equal(app.versions.length, 1);
});

test('expandUrlTemplate encodes values', () => {
  assert.equal(
    expandUrlTemplate('https://x/{bundleIdentifier}/{version}+{buildVersion}/{name}.ipa', { bundleIdentifier: 'a.b', version: '1.0 beta', buildVersion: '7', name: 'My App' }),
    'https://x/a.b/1.0%20beta+7/My%20App.ipa',
  );
});

test('cli: exit codes and formats', async () => {
  const ipaFile = await makeIpa();
  const ipa = await inspectIpa(ipaFile);
  const src = goodSource();
  src.apps[0].versions[0].size = ipa.size;
  src.apps[0].versions[0].sha256 = ipa.sha256;
  const good = await tempFile('good.json', JSON.stringify(src, null, 2));
  src.apps[0].versions[0].buildVersion = '1';
  const bad = await tempFile('bad.json', JSON.stringify(src, null, 2));

  let c = captureIo();
  assert.equal(await main([good, '--ipa', ipaFile], c.io), 0);
  assert.match(c.out.join('\n'), /0 errors, 0 warnings/);

  c = captureIo();
  assert.equal(await main(['check', bad, '--ipa', ipaFile, '--format', 'json'], c.io), 1);
  const json = JSON.parse(c.out.join('\n'));
  assert.equal(json.counts.error, 1);
  assert.equal(json.results[0].issues.find((i) => i.severity === 'error').rule, 'ipa-build-mismatch');

  c = captureIo();
  assert.equal(await main([bad, '--ipa', ipaFile, '--format', 'github'], c.io), 1);
  assert.match(c.out.join('\n'), /^::error file=.*bad\.json,line=\d+,col=\d+,title=altsource-lint%3A ipa-build-mismatch::/m);

  c = captureIo();
  assert.equal(await main([good, '--download', 'sometimes'], c.io), 2);
  c = captureIo();
  assert.equal(await main([], c.io), 2);
  c = captureIo();
  assert.equal(await main(['--version'], c.io), 0);
  assert.match(c.out[0], /^\d+\.\d+\.\d+$/);
});

test('cli: --strict fails on warnings; --no-info hides suggestions', async () => {
  const src = goodSource();
  delete src.apps[0].versions[0].buildVersion;
  delete src.apps[0].versions[0].sha256;
  const file = await tempFile('warn.json', JSON.stringify(src, null, 2));
  let c = captureIo();
  assert.equal(await main([file], c.io), 0);
  c = captureIo();
  assert.equal(await main([file, '--strict', '--no-info'], c.io), 1);
  assert.doesNotMatch(c.out.join('\n'), /sha256/);
});

test('cli: inspect and add commands', async () => {
  const ipaFile = await makeIpa({ version: '2.0.0', buildVersion: '60' });
  let c = captureIo();
  assert.equal(await main(['inspect', ipaFile], c.io), 0);
  assert.match(c.out.join('\n'), /com\.example\.demo[\s\S]*"buildVersion": "60"[\s\S]*com\.apple\.security\.application-groups/);

  const file = await tempFile('source.json', JSON.stringify(goodSource(), null, 2));
  c = captureIo();
  assert.equal(await main(['add', file, ipaFile, '--url', 'https://example.com/{version}.ipa', '--notes', 'Big release'], c.io), 0);
  const written = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(written.apps[0].versions[0].downloadURL, 'https://example.com/2.0.0.ipa');

  c = captureIo();
  assert.equal(await main(['add', file, ipaFile], c.io), 2);
  assert.match(c.err.join('\n'), /download URL is required/);
});

test('bin script runs as a real process', async () => {
  const file = await tempFile('source.json', JSON.stringify(goodSource(), null, 2));
  const { stdout } = await run(process.execPath, [BIN, file, '--no-info']);
  assert.match(stdout, /no problems found/);
  await assert.rejects(run(process.execPath, [BIN, '/nope.json']), (err) => err.code === 1);
});

test('GitHub Action entry point writes annotations, outputs and a summary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'action-'));
  const outputFile = join(dir, 'output');
  const summaryFile = join(dir, 'summary');
  await writeFile(outputFile, '');
  await appendFile(summaryFile, '');
  const src = goodSource();
  src.apps[0].category = 'tools';
  const file = await tempFile('source.json', JSON.stringify(src, null, 2));
  const env = {
    ...process.env,
    INPUT_SOURCE: file,
    INPUT_DOWNLOAD: 'none',
    INPUT_STRICT: 'false',
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: summaryFile,
  };
  const err = await run(process.execPath, [ACTION], { env }).then(() => null, (e) => e);
  assert.equal(err?.code, 1);
  assert.match(err.stdout, /::error file=.*source\.json,line=\d+,col=\d+,title=altsource-lint%3A app-category-invalid::/);
  assert.match(await readFile(outputFile, 'utf8'), /errors=1\nwarnings=0/);
  assert.match(await readFile(summaryFile, 'utf8'), /❌ altsource-lint: 1 error/);
});
