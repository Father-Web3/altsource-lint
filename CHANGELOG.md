# Changelog

## 0.1.1 (2026-12-04)

Fixes found by running altsource-lint against public sources:

- Apps that only use the older single-release fields (`version`, `downloadURL`, `size` on the app, no `versions`
  array) are a warning instead of "nothing to install", and are still checked against their IPA.
- The older `appPermissions` forms (`entitlements` as `{ "name" }` objects, `privacy` as an array) are a warning
  instead of a type error, and are understood when comparing with the IPA.
- Dates that aren't zero-padded (`2023-2-02`) are a warning instead of an error.
- `version-order` only checks that `versions[0]` is the newest release, and pre-releases now rank below their
  release (`2.2.1.beta.1` < `2.2.1`).
- AltStore PAL apps are no longer downloaded as IPAs with `--download` (they ship as ADPs); a note is shown instead.

## 0.1.0 (2026-12-04)

First release.

- Lint AltStore-format source JSON: required fields, types, URLs, colors, ISO 8601 dates, categories, screenshots,
  duplicate IDs, version order, legacy-field drift, typo suggestions for unknown keys, JSON5 portability.
- Verify a source against IPAs (local files or downloaded from `downloadURL`): bundle ID, version, build, size, SHA-256,
  minimum iOS, entitlements and privacy usage descriptions, including app extensions.
- `add` command: write a correct version entry and `appPermissions` from an IPA.
- `inspect` command: show what an IPA contains, ready to paste into a source.
- Output as pretty text, JSON or GitHub annotations; GitHub Action with job summary and outputs.
