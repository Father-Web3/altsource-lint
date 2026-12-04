// GitHub Action entry point. No @actions/* dependencies: inputs come from
// INPUT_* environment variables and outputs/summary go to the files GitHub provides.

import { appendFile } from 'node:fs/promises';
import { lintSourceFile, countIssues } from './lint.js';
import { formatGithub, formatMarkdownSummary } from './report.js';

function input(name, fallback = '') {
  const value = process.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function list(value) {
  return value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}

function bool(value) {
  return /^(true|yes|1|on)$/i.test(value);
}

export async function run() {
  const sources = list(input('source'));
  if (sources.length === 0) {
    process.stdout.write('::error title=altsource-lint::The "source" input is required.\n');
    return 2;
  }
  const download = input('download', 'none');
  if (!['none', 'latest', 'all'].includes(download)) {
    process.stdout.write('::error title=altsource-lint::"download" must be none, latest or all.\n');
    return 2;
  }
  const options = {
    ipas: list(input('ipa')),
    download,
    pal: bool(input('pal', 'false')),
    ignoreEntitlements: list(input('ignore-entitlements')),
    maxDownloadBytes: Number(input('max-download-mb', '2048')) * 1024 * 1024,
    log: (m) => process.stdout.write(`${m}\n`),
  };

  const results = [];
  for (const source of sources) results.push(await lintSourceFile(source, options));

  const annotations = formatGithub(results);
  if (annotations) process.stdout.write(`${annotations}\n`);

  const counts = countIssues(results);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${formatMarkdownSummary(results)}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `errors=${counts.error}\nwarnings=${counts.warning}\n`);
  }
  process.stdout.write(`altsource-lint: ${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} suggestion(s)\n`);
  return counts.error > 0 || (bool(input('strict', 'false')) && counts.warning > 0) ? 1 : 0;
}

run().then(
  (code) => { process.exitCode = code; },
  (err) => {
    process.stdout.write(`::error title=altsource-lint::${String(err?.stack ?? err).replace(/\n/g, '%0A')}\n`);
    process.exitCode = 1;
  },
);
