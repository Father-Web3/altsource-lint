# altsource-lint

[![CI](https://github.com/Father-Web3/altsource-lint/actions/workflows/ci.yml/badge.svg)](https://github.com/Father-Web3/altsource-lint/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/altsource-lint.svg)](https://www.npmjs.com/package/altsource-lint)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Catch broken AltStore sources before your users do.**

`altsource-lint` checks AltStore-format source JSON (the format read by AltStore, SideStore, Feather and other sideloading apps) against the
[spec](https://faq.altstore.io/developers/make-a-source) **and against the real `.ipa` files it points to**.

Since AltStore 2.0, the app checks every download against the source: version, build number, SHA-256, and the
app's entitlements and privacy permissions. When they don't match, users get a scary "undeclared permissions" alert
or a failed install. Sources drift easily: you rebuild an IPA, add an entitlement, or swap a file on a release, and forget to update the JSON.
Tools exist to *generate* sources; this one tells you when a source is *wrong*, and fixes it.

- 🔍 **Lints** structure, types, dates, colors, URLs, duplicate IDs, version order, and typos in keys, with line numbers.
- 📦 **Opens the IPA** (zip → Info.plist → Mach-O code signature) to read the real bundle ID, version, build, minimum iOS,
  entitlements and usage descriptions, including from app extensions.
- 🌐 **Downloads** each `downloadURL` (optional) to catch dead links and replaced files.
- 🛠 **Fixes**: `altsource-lint add` writes a correct version entry and `appPermissions` straight from an IPA.
- ✅ **GitHub Action** with annotations on the exact line in pull requests.
- Zero dependencies. Node 22+.

## Quick start

```sh
npx altsource-lint source.json                        # structure only
npx altsource-lint source.json --ipa build/MyApp.ipa  # + compare with a local build
npx altsource-lint source.json --download latest      # + download and compare each app's latest IPA
npx altsource-lint https://example.com/source.json --download latest   # lint someone else's source
```

Example output for [`examples/broken-source.json`](examples/broken-source.json) (suggestions hidden with `--no-info`):

```
examples/broken-source.json
  9:5     ✖ error   apps[0].bundleIdentifier  Missing required `bundleIdentifier`. [missing-field]
  14:7    ✖ error   apps[0].category  Category "productivity" isn't recognised. Use one of: developer, entertainment, games, lifestyle, other, photo-video, social, utilities. [app-category-invalid]
  23:9    ⚠ warning apps[0].versions[1]  versions[1] (1.2.0) looks newer than versions[0] (1.1.0). AltStore treats versions[0] as the latest, so new releases belong at the start of the array. [version-order]
  25:11   ✖ error   apps[0].versions[1].date  `date` must be an ISO 8601 date such as "2026-01-31" or "2026-01-31T12:00:00Z"; got "2026-11-31". [date-invalid]
  28:11   ✖ error   apps[0].versions[1].size  `size` must be a positive whole number of bytes (not a string). [type]
  35:11   ⚠ warning apps[0].appPermissions.entitlements[0]  "application-identifier" is added automatically and shouldn't be listed. [entitlement-automatic]
  42:7    ⚠ warning apps[0].bundleIdentifer  Unknown key "bundleIdentifer". Did you mean "bundleIdentifier"? [unknown-key]
  51:7    ⚠ warning news[0].appID  News item links to "dev.example.notely", which is not an app in this source. [news-app-unknown]

✖ 4 errors, 4 warnings
```

And when a source is checked against its IPA (`altsource-lint source.json --ipa Notely.ipa`):

```
source.json
  checked apps[0].versions[0] against Notely.ipa
  23:11   ⚠ warning apps[0].versions[0].size  Source says 4812331 bytes but Notely.ipa is 3315 bytes. The file was probably replaced without updating the source. [ipa-size-mismatch]
  36:9    ✖ error   apps[0].appPermissions.entitlements  Notely.ipa uses entitlements the source doesn't declare: keychain-access-groups. AltStore will warn users or refuse to install. [ipa-entitlements-undeclared]

✖ 1 error, 1 warning
```

## Fix a source from an IPA

```sh
npx altsource-lint add source.json build/MyApp.ipa \
  --url "https://github.com/me/myapp/releases/download/v{version}/MyApp.ipa" \
  --notes "Bug fixes and improvements"
```

This puts a new entry at the top of `versions` with `version`, `buildVersion`, `date`, `downloadURL`, `size`, `sha256`
and `minOSVersion`, and replaces `appPermissions` with what the IPA actually uses. Adding a build that's already
listed updates it in place. Legacy app-level fields (`version`, `size`, …) are kept in sync if your source has them.
Indentation is preserved. `--url` accepts `{version}`, `{buildVersion}`, `{bundleIdentifier}` and `{name}`.

For an app that isn't in the source yet, also pass `--developer`, `--description` and `--icon`.

To just see what an IPA contains:

```sh
npx altsource-lint inspect MyApp.ipa          # human-readable + paste-ready JSON
npx altsource-lint inspect MyApp.ipa --json   # everything, machine-readable
```

## GitHub Action

Lint the source on every pull request, with annotations on the changed lines:

```yaml
# .github/workflows/source.yml
name: Source
on:
  pull_request:
    paths: ['source.json']
  push:
    branches: [main]
    paths: ['source.json']

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: Father-Web3/altsource-lint@v0.1.1
        with:
          source: source.json
          download: latest   # also verify the latest IPA of every app
```

Update the source automatically when you publish a release:

```yaml
on:
  release:
    types: [published]

permissions:
  contents: write

jobs:
  update-source:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: gh release download "$TAG" --pattern '*.ipa' --dir build
        env:
          GH_TOKEN: ${{ github.token }}
          TAG: ${{ github.event.release.tag_name }}
      - run: >
          npx altsource-lint@0 add source.json build/MyApp.ipa
          --url "https://github.com/${{ github.repository }}/releases/download/${{ github.event.release.tag_name }}/MyApp.ipa"
          --notes "${{ github.event.release.name }}"
      - run: npx altsource-lint@0 source.json --ipa build/MyApp.ipa
      - run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit -am "source: ${{ github.event.release.tag_name }}" && git push
```

| Input | Default | Description |
|---|---|---|
| `source` | *(required)* | Path(s) or URL(s) of source JSON, separated by newlines or commas |
| `ipa` | | Local `.ipa` file(s) to verify against |
| `download` | `none` | `latest` or `all`: download IPAs from `downloadURL` and verify them |
| `strict` | `false` | Fail on warnings too |
| `pal` | `false` | Require AltStore PAL fields (`marketplaceID`) |
| `ignore-entitlements` | | Entitlements that don't need declaring |
| `max-download-mb` | `2048` | Skip larger downloads |

Outputs: `errors`, `warnings`. A summary table is added to the job summary.

## CLI reference

```
altsource-lint [check] <source.json|URL>... [options]
  --ipa <file>              Verify against a local .ipa (repeatable)
  --download <mode>         none (default), latest, all
  --pal                     Require AltStore PAL fields (marketplaceID)
  --strict                  Exit 1 on warnings too
  --format <fmt>            pretty (default), json, github
  --no-info                 Hide suggestions
  --ignore-entitlement <e>  Don't require this entitlement to be declared (repeatable)
  --max-download-mb <n>     Skip downloads larger than this (default 2048)
```

Exit codes: `0` ok, `1` problems found, `2` usage error.

## What counts as an error

- **Error**: something that's invalid or will break installs or updates: invalid JSON, missing required fields,
  wrong types, a build or hash that doesn't match the IPA, undeclared entitlements or permissions, dead download links.
- **Warning**: it works, but it's wrong or risky: missing `buildVersion` on the latest release, stale `size`,
  versions out of order, declared permissions the app doesn't use, typos in key names, JSON5-only syntax
  (AltStore 2 reads JSON5, but other apps may expect strict JSON).
- **Suggestion** (`info`): improvements such as adding `sha256` or `minOSVersion`. Hide them with `--no-info`.

## Rules

| Rule | Severity | What it checks |
|---|---|---|
| `json-syntax` | error | Invalid JSON, with a plain-language reason and position |
| `json5-comment`, `json5-trailing-comma` | warning | JSON5 syntax that strict-JSON readers reject |
| `missing-field`, `type`, `empty` | error | Required fields and value types |
| `url-invalid`, `color-invalid`, `date-invalid` | error | URL, hex color and ISO 8601 date formats |
| `app-category-invalid` | error | `category` is one of the eight AltStore categories |
| `app-duplicate-bundle-id`, `news-duplicate-identifier`, `version-duplicate` | error | Uniqueness |
| `version-size-missing`, `version-sha256-invalid`, `version-os-format`, `version-os-range` | error | Version entry details |
| `screenshot-size-missing` | error | iPad screenshots need `width` and `height` |
| `version-build-missing` | warning | Latest version has no `buildVersion` |
| `version-order` | warning | `versions[0]` must be the newest release (pre-releases rank below their release) |
| `app-legacy-format` | warning | App only has the older single-release fields (`version`, `downloadURL` on the app); still checked against the IPA |
| `app-permissions-old-format` | warning | `entitlements` as `{ "name" }` objects or `privacy` as an array (older forms) |
| `date-not-padded` | warning | Dates like `2023-2-02`, which strict ISO 8601 parsers reject |
| `app-permissions-missing`, `app-entitlements-undeclared`, `app-privacy-undeclared` | warning | `appPermissions` is present and explicit |
| `entitlement-automatic`, `entitlement-duplicate` | warning | Entitlements that shouldn't be listed |
| `app-legacy-field-mismatch`, `app-legacy-permissions` | warning | Old app-level fields out of sync / outdated format |
| `unknown-key` | warning | Probable typos in key names |
| `featured-app-unknown`, `news-app-unknown` | warning | References to apps that don't exist |
| `ipa-bundle-id-mismatch`, `ipa-version-mismatch`, `ipa-build-mismatch`, `ipa-sha256-mismatch` | error | Source vs. IPA |
| `ipa-entitlements-undeclared`, `ipa-privacy-undeclared` | error | IPA uses permissions the source doesn't declare |
| `ipa-version-not-listed`, `ipa-app-not-in-source` | error | A local IPA isn't in the source |
| `download-failed`, `ipa-unreadable` | error | Dead or wrong `downloadURL` |
| `ipa-size-mismatch`, `ipa-min-os-mismatch`, `ipa-entitlements-unused`, `ipa-privacy-unused`, `ipa-privacy-undeclared-extension` | warning | Source vs. IPA drift |
| `version-sha256-missing`, `ipa-min-os-undeclared`, `source-identifier-missing`, `privacy-key-format`, `download-skipped-pal`, … | info | Suggestions and notes |

## Use it from code

```js
import { lintSourceFile, inspectIpa, addVersionToSource } from 'altsource-lint';

const result = await lintSourceFile('source.json', { ipas: ['MyApp.ipa'] });
for (const issue of result.issues) console.log(issue.line, issue.severity, issue.message);

const ipa = await inspectIpa('MyApp.ipa');
console.log(ipa.version, ipa.buildVersion, ipa.entitlements);
```

## How it reads IPAs

Only the files it needs are decompressed: each bundle's `Info.plist` (XML or binary) and executable. Entitlements come from
the entitlements blob in the Mach-O code signature (thin or universal binaries). The `application-identifier` and
`com.apple.developer.team-identifier` entitlements are ignored because the signing tool adds them. App extensions in
`PlugIns/` and `Extensions/` are included, as AltStore expects. Unsigned binaries have no entitlements, and the tool notes when it finds one.

## Contributing

Bug reports, false positives and new rules are very welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), which also lists open ideas
that make good first contributions.

## License

[MIT](LICENSE)
