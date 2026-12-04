import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { lintSourceFile, countIssues } from './lint.js';
import { formatPretty, formatJson, formatGithub } from './report.js';
import { inspectIpa } from './ipa.js';
import { addVersionToSource, AddError } from './add.js';
import { VERSION } from './version.js';

const HELP = `altsource-lint ${VERSION}
Lint AltStore / Feather / SideStore source JSON and check it against the real IPAs.

Usage
  altsource-lint [check] <source.json|URL>... [options]
  altsource-lint inspect <app.ipa> [--json]
  altsource-lint add <source.json> <app.ipa> --url <downloadURL> [options]

check options
  --ipa <file>              Verify the source against a local .ipa (repeatable)
  --download <mode>         Download IPAs from downloadURL and verify them:
                              none (default), latest, all
  --pal                     Also require AltStore PAL fields (marketplaceID)
  --strict                  Exit with an error on warnings too
  --format <fmt>            pretty (default), json, github
  --no-info                 Hide suggestions
  --ignore-entitlement <e>  Don't require this entitlement to be declared (repeatable)
  --max-download-mb <n>     Skip downloads larger than this (default 2048)

add options
  --url <url>               downloadURL; may use {version}, {buildVersion},
                            {bundleIdentifier} and {name} placeholders
  --notes <text>            Release notes for this version
  --date <iso8601>          Release date (default: now)
  --keep-permissions        Don't replace appPermissions with the IPA's
  --dry-run                 Print the result instead of writing the file
  For an app that isn't in the source yet:
  --developer <name>  --description <text>  --icon <url>  [--name <name>]

Exit codes: 0 = ok, 1 = problems found, 2 = usage error.
Docs: https://github.com/Father-Web3/altsource-lint`;

export async function main(argv = process.argv.slice(2), io = defaultIo()) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        ipa: { type: 'string', multiple: true },
        download: { type: 'string' },
        pal: { type: 'boolean' },
        strict: { type: 'boolean' },
        format: { type: 'string' },
        'no-info': { type: 'boolean' },
        'ignore-entitlement': { type: 'string', multiple: true },
        'max-download-mb': { type: 'string' },
        json: { type: 'boolean' },
        url: { type: 'string' },
        notes: { type: 'string' },
        date: { type: 'string' },
        developer: { type: 'string' },
        description: { type: 'string' },
        icon: { type: 'string' },
        name: { type: 'string' },
        'keep-permissions': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
      },
    });
  } catch (err) {
    io.stderr(`${err.message}\nRun "altsource-lint --help" for usage.`);
    return 2;
  }
  const { values: opts, positionals } = parsed;

  if (opts.version) { io.stdout(VERSION); return 0; }
  if (opts.help || positionals.length === 0) { io.stdout(HELP); return positionals.length === 0 && !opts.help ? 2 : 0; }

  const [command, ...rest] = positionals;
  try {
    if (command === 'inspect') return await inspectCommand(rest, opts, io);
    if (command === 'add') return await addCommand(rest, opts, io);
    return await checkCommand(command === 'check' ? rest : positionals, opts, io);
  } catch (err) {
    io.stderr(`altsource-lint: ${err.message}`);
    return err instanceof AddError ? 2 : 1;
  }
}

async function checkCommand(files, opts, io) {
  if (files.length === 0) { io.stderr('No source file given.'); return 2; }
  const download = opts.download ?? 'none';
  if (!['none', 'latest', 'all'].includes(download)) { io.stderr('--download must be none, latest or all'); return 2; }
  const format = opts.format ?? 'pretty';
  if (!['pretty', 'json', 'github'].includes(format)) { io.stderr('--format must be pretty, json or github'); return 2; }
  const maxMb = opts['max-download-mb'] !== undefined ? Number(opts['max-download-mb']) : 2048;
  if (!(maxMb > 0)) { io.stderr('--max-download-mb must be a positive number'); return 2; }

  const results = [];
  for (const file of files) {
    results.push(await lintSourceFile(file, {
      ipas: opts.ipa ?? [],
      download,
      pal: Boolean(opts.pal),
      ignoreEntitlements: opts['ignore-entitlement'] ?? [],
      maxDownloadBytes: maxMb * 1024 * 1024,
      log: format === 'pretty' ? (m) => io.stderr(m) : () => {},
    }));
  }
  if (opts['no-info']) for (const r of results) r.issues = r.issues.filter((i) => i.severity !== 'info');

  if (format === 'json') io.stdout(formatJson(results));
  else if (format === 'github') { const out = formatGithub(results); if (out) io.stdout(out); }
  else io.stdout(formatPretty(results, { color: io.color, showInfo: !opts['no-info'] }));

  const counts = countIssues(results);
  return counts.error > 0 || (opts.strict && counts.warning > 0) ? 1 : 0;
}

async function inspectCommand(files, opts, io) {
  if (files.length !== 1) { io.stderr('Usage: altsource-lint inspect <app.ipa> [--json]'); return 2; }
  const ipa = await inspectIpa(files[0], { ignoreEntitlements: opts['ignore-entitlement'] ?? [] });
  if (opts.json) { io.stdout(JSON.stringify(ipa, null, 2)); return 0; }
  const entry = {
    version: ipa.version,
    buildVersion: ipa.buildVersion,
    date: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    downloadURL: 'https://example.com/path/to/app.ipa',
    size: ipa.size,
    sha256: ipa.sha256,
    ...(ipa.minOSVersion ? { minOSVersion: ipa.minOSVersion } : {}),
  };
  const lines = [
    `${ipa.name}  ${ipa.bundleIdentifier}`,
    `version ${ipa.version} (build ${ipa.buildVersion}), iOS ${ipa.minOSVersion ?? '?'}+, ${ipa.size} bytes`,
    `sha256  ${ipa.sha256}`,
    `signed  ${ipa.signed ? 'yes' : 'no'}${ipa.extensions.length ? `, ${ipa.extensions.length} app extension(s)` : ''}`,
    '',
    'Version entry (put it first in "versions"):',
    JSON.stringify(entry, null, 2),
    '',
    'appPermissions:',
    JSON.stringify({ entitlements: ipa.entitlements, privacy: ipa.privacy }, null, 2),
  ];
  if (ipa.notes.length) lines.push('', 'Notes:', ...ipa.notes.map((n) => `  - ${n}`));
  io.stdout(lines.join('\n'));
  return 0;
}

async function addCommand(args, opts, io) {
  if (args.length !== 2) { io.stderr('Usage: altsource-lint add <source.json> <app.ipa> --url <downloadURL>'); return 2; }
  const [sourceFile, ipaFile] = args;
  const sourceText = await readFile(sourceFile, 'utf8');
  const ipa = await inspectIpa(ipaFile);
  const { text, changes } = addVersionToSource(sourceText, ipa, {
    url: opts.url,
    notes: opts.notes,
    date: opts.date,
    developerName: opts.developer,
    description: opts.description,
    iconURL: opts.icon,
    name: opts.name,
    keepPermissions: Boolean(opts['keep-permissions']),
  });
  if (opts['dry-run']) {
    io.stdout(text.replace(/\n$/, ''));
  } else {
    await writeFile(sourceFile, text);
    io.stdout(`Updated ${sourceFile}:\n${changes.map((c) => `  - ${c}`).join('\n')}`);
  }
  return 0;
}

function defaultIo() {
  return {
    stdout: (s) => process.stdout.write(`${s}\n`),
    stderr: (s) => process.stderr.write(`${s}\n`),
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  };
}
