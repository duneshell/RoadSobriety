# Changelog

All notable changes. Versions follow [Semantic Versioning](https://semver.org/). Releases are published
by pushing a tag such as `v1.0.0`; the release notes are that version's section below.

## [Unreleased]

## [1.2.0] - 2026-12-06

### Changed
- Keys tab: **Send to keyboard** now sends only what changed since the keyboard's settings were last
  read or sent. Turning on turbo mode, for example, no longer rewrites every key's actuation point.
  The new **Send all key settings** button writes everything, as Send did before. Loading a settings
  file still applies it in full on the next Send.

## [1.1.0] - 2026-12-06

### Fixed
- Linux helper, `--fake`: live view on the newer models (A75 Ultra, A75 Master, X60) failed with
  "No key travel data" because the simulated keyboard did not answer that request.

### Security
- Linux helper: a connection whose owner cannot be determined is now refused instead of trusted.
- Linux helper: the browser is started through a private file instead of the address, so the secret
  token no longer appears in a command line other users on the computer can list.
- Linux helper: no longer points `XDG_RUNTIME_DIR` at a folder that does not exist on systems
  without systemd or elogind.

### Changed
- The page's script and the protocol core were rewritten for readability (named variables, at most
  120 characters per line). The packets sent to the keyboard are unchanged; the tests below check this.

### Added
- Page tests: headless Chrome drives the real page against the helper's simulated keyboard for five
  models and compares every packet the page sends with stored checksums.
- The two simulated keyboards (in the tests and in the helper) are checked to behave the same.
- Lint: line length, whitespace, TODOs without an issue number, and syntax of every program file.
- `SECURITY.md`, this changelog, and a release workflow that attaches SHA-256 checksums.
- CI actions are pinned to exact commits.
