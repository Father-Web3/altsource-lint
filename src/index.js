// Public API. Everything the CLI and the GitHub Action do is available here.

export { lintSourceFile, countIssues } from './lint.js';
export { lintSource, CATEGORIES, compareVersions, parseIsoDate } from './rules.js';
export { verifyAgainstIpa, matchIpaToSource } from './verify.js';
export { inspectIpa, sha256File, AUTOMATIC_ENTITLEMENTS, IpaError } from './ipa.js';
export { addVersionToSource, expandUrlTemplate, AddError } from './add.js';
export { formatPretty, formatJson, formatGithub, formatMarkdownSummary } from './report.js';
export { parsePlist, PlistError } from './plist.js';
export { readEntitlements, MachOError } from './macho.js';
export { openZip, ZipError } from './zip.js';
export { parseJsonWithLocations, JsonSyntaxError } from './json.js';
export { VERSION } from './version.js';
