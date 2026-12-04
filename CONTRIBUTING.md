# Contributing

Thanks for helping! This project is small on purpose: plain JavaScript (ES modules), no runtime dependencies,
and tests that run without network access or real IPAs.

## Setup

```sh
git clone https://github.com/Father-Web3/altsource-lint
cd altsource-lint
npm test            # Node 22 or newer
node bin/altsource-lint.js examples/broken-source.json
```

## Layout

| File | What it does |
|---|---|
| `src/rules.js` | Structural rules for source JSON |
| `src/verify.js` | Source-vs-IPA comparison |
| `src/ipa.js` | Reads an IPA (uses `zip.js`, `plist.js`, `macho.js`) |
| `src/json.js` | JSON parser that keeps line numbers |
| `src/lint.js` | Puts it all together (local IPAs, downloads, locations) |
| `src/add.js` | The `add` command |
| `src/report.js` | Output formats (pretty, JSON, GitHub annotations, job summary) |
| `src/cli.js`, `src/action.js` | Command line and GitHub Action entry points |
| `test/helpers/fixtures.js` | Builds synthetic zips, Mach-O binaries and IPAs for tests |

## Adding or changing a rule

1. Add the check in `src/rules.js` (structure) or `src/verify.js` (needs the IPA).
2. Give it a stable kebab-case rule ID and a message that says **what's wrong and how to fix it**.
3. Pick the severity using the guide in the README: errors break installs, warnings are drift or risk, info is a suggestion.
4. Add a test, and a row to the rules table in the README.

If a rule fires on a source that works fine in AltStore, SideStore or Feather, that's a bug. Please open a
"false positive" issue with the source URL.

## Good first contributions

- **JSON Schema** for source files, so editors can autocomplete and validate while typing.
- **SARIF output** (`--format sarif`) for GitHub code scanning.
- **Check that `iconURL`, screenshot and news image URLs respond** (behind a flag, since it needs network).
- **AltStore PAL ADP support**: verify `downloadURL` pointing at an ADP `manifest.json` and `assetURLs`.
- **`--fix` mode** for safe structural fixes (sorting `versions`, removing automatic entitlements).
- **Watch app support**: include entitlements from `Watch/*.app` bundles if AltStore checks them.

Comment on an issue before starting something big so work doesn't overlap.

## Releasing (maintainers)

1. Update `version` in `package.json` **and** `src/version.js`, and add a `CHANGELOG.md` entry.
2. Update the Action version in the README examples (`Father-Web3/altsource-lint@vX.Y.Z`).
3. Commit, then publish a GitHub release with a new tag `vX.Y.Z`. The `release` workflow runs the tests,
   checks the tag matches the version, and publishes to npm (it skips versions that are already published).

npm publishing uses [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored in the repo.
npm only allows it for packages that already exist, so the very first version is published by hand:

```sh
npm login
npm publish --access public
```

Then, on npmjs.com, open the package's **Settings → Trusted publishing**, choose GitHub Actions, and enter
owner `Father-Web3`, repository `altsource-lint`, workflow `release.yml`, and allow `npm publish`.
