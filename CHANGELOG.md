# Changelog

## 0.1.0 (2026-12-04)

First release.

- Lint AltStore-format source JSON: required fields, types, URLs, colors, ISO 8601 dates, categories, screenshots,
  duplicate IDs, version order, legacy-field drift, typo suggestions for unknown keys, JSON5 portability.
- Verify a source against IPAs (local files or downloaded from `downloadURL`): bundle ID, version, build, size, SHA-256,
  minimum iOS, entitlements and privacy usage descriptions, including app extensions.
- `add` command: write a correct version entry and `appPermissions` from an IPA.
- `inspect` command: show what an IPA contains, ready to paste into a source.
- Output as pretty text, JSON or GitHub annotations; GitHub Action with job summary and outputs.
