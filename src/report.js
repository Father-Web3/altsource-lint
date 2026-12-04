import { countIssues } from './lint.js';

/** @typedef {import('./lint.js').LintResult} LintResult */

const ICON = { error: '✖', warning: '⚠', info: 'ℹ' };

/**
 * Human-readable output for terminals.
 * @param {LintResult[]} results
 * @param {{ color?: boolean, showInfo?: boolean }} [options]
 */
export function formatPretty(results, { color = false, showInfo = true } = {}) {
  const c = color
    ? { red: (s) => `\x1b[31m${s}\x1b[0m`, yellow: (s) => `\x1b[33m${s}\x1b[0m`, blue: (s) => `\x1b[34m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m`, green: (s) => `\x1b[32m${s}\x1b[0m` }
    : { red: id, yellow: id, blue: id, dim: id, bold: id, green: id };
  const paint = { error: c.red, warning: c.yellow, info: c.blue };
  const lines = [];

  for (const result of results) {
    const shown = result.issues.filter((i) => showInfo || i.severity !== 'info');
    lines.push(c.bold(result.file));
    for (const check of result.checked) {
      const where = check.versionIndex < 0 ? `apps[${check.appIndex}]` : `apps[${check.appIndex}].versions[${check.versionIndex}]`;
      lines.push(c.dim(`  checked ${where} against ${check.label}`));
    }
    if (shown.length === 0) {
      lines.push(`  ${c.green('✔ no problems found')}`);
    }
    for (const issue of shown) {
      const where = `${issue.line}:${issue.column}`.padEnd(7);
      const sev = paint[issue.severity](`${ICON[issue.severity]} ${issue.severity.padEnd(7)}`);
      const path = issue.path ? `${c.dim(issue.path)}  ` : '';
      lines.push(`  ${c.dim(where)} ${sev} ${path}${issue.message} ${c.dim(`[${issue.rule}]`)}`);
    }
    lines.push('');
  }

  const counts = countIssues(results);
  const summary = [
    `${counts.error} error${counts.error === 1 ? '' : 's'}`,
    `${counts.warning} warning${counts.warning === 1 ? '' : 's'}`,
  ];
  if (showInfo) summary.push(`${counts.info} suggestion${counts.info === 1 ? '' : 's'}`);
  const line = summary.join(', ');
  lines.push(counts.error ? c.red(c.bold(`✖ ${line}`)) : counts.warning ? c.yellow(`⚠ ${line}`) : c.green(`✔ ${line}`));
  return lines.join('\n');
}

/**
 * @param {LintResult[]} results
 */
export function formatJson(results) {
  return JSON.stringify({ results, counts: countIssues(results) }, null, 2);
}

/**
 * GitHub Actions workflow commands, which show up as annotations on the PR diff.
 * @param {LintResult[]} results
 */
export function formatGithub(results) {
  const out = [];
  const level = { error: 'error', warning: 'warning', info: 'notice' };
  for (const result of results) {
    for (const issue of result.issues) {
      const props = [
        /^https?:/i.test(result.file) ? null : `file=${escapeProperty(result.file)}`,
        `line=${issue.line}`,
        `col=${issue.column}`,
        `title=${escapeProperty(`altsource-lint: ${issue.rule}`)}`,
      ].filter(Boolean).join(',');
      const path = issue.path ? `${issue.path}: ` : '';
      out.push(`::${level[issue.severity]} ${props}::${escapeData(path + issue.message)}`);
    }
  }
  return out.join('\n');
}

/**
 * Markdown for $GITHUB_STEP_SUMMARY.
 * @param {LintResult[]} results
 */
export function formatMarkdownSummary(results) {
  const counts = countIssues(results);
  const head = counts.error
    ? `### ❌ altsource-lint: ${counts.error} error(s), ${counts.warning} warning(s)`
    : counts.warning
      ? `### ⚠️ altsource-lint: ${counts.warning} warning(s)`
      : '### ✅ altsource-lint: source looks good';
  const lines = [head, ''];
  for (const result of results) {
    lines.push(`**${mdEscape(result.file)}**`, '');
    if (result.checked.length) {
      lines.push(`Checked against: ${result.checked.map((c) => `\`${mdEscape(c.label)}\``).join(', ')}`, '');
    }
    if (result.issues.length === 0) {
      lines.push('No problems found.', '');
      continue;
    }
    lines.push('| | Line | Where | Problem | Rule |', '|---|---|---|---|---|');
    const icon = { error: '❌', warning: '⚠️', info: 'ℹ️' };
    for (const i of result.issues) {
      lines.push(`| ${icon[i.severity]} | ${i.line} | \`${mdEscape(i.path || '-')}\` | ${mdEscape(i.message)} | \`${i.rule}\` |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function id(s) {
  return s;
}

function escapeData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(s) {
  return escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function mdEscape(s) {
  return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
