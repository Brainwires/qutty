# Contributing to Qutty

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Setup

- [Deno](https://deno.com) **2.9.8** exactly: `deno upgrade --version 2.9.8`.
  The desktop runtime is built for that version.
- Terminals come from denext's Deno runtime (`Deno.openPty`), so there is no
  native addon to build. `deno task test` runs the unit tests on denext's Deno
  toolchain (downloaded on first use), which has `Deno.openPty`; stock Deno has
  none.
- macOS: nothing else.
- Linux: to build the Linux packages (AppImage, `.deb`, tarball; the AppImage
  needs [appimagetool](https://github.com/AppImage/appimagetool/releases) on
  `PATH`):

  ```sh
  deno task desktop:package:linux --format tar.gz,deb,appimage
  ```

  Check a package without the UI: `QUTTY_PTY_SELFTEST=1` starts a shell, has it
  answer and exits 0. Run it under a throwaway `HOME`, with `xvfb-run` on a
  machine with no display.

Then:

```sh
deno task desktop     # run the app
deno task test        # unit tests
deno task test:e2e    # browser tests (headless Chromium, downloaded on first run)
```

`deno task dev` runs the UI in a browser with a demo shell, which is handy for
layout work.

## Pull requests

`main` is protected. Every change goes through a pull request, and CI must pass
before it can merge:

- `deno fmt --check` and `deno lint`
- `deno task check`: type-check (run `deno task export` first, it generates
  `.deno-desktop/config.json`)
- `deno task fallow`: no dead code, no new duplication, health score at least 85
- unit tests on macOS Apple Silicon, macOS Intel and Linux
- end-to-end tests in Chromium

Run them locally before pushing:

```sh
deno fmt && deno lint && deno task export && deno task check && deno task fallow && deno task test
```

Please:

- keep a PR to one topic, and add or update tests for what it changes;
- add a line under `## Unreleased` in `CHANGELOG.md` for anything user-visible;
- leave the user's own key bindings alone: Qutty honors macOS
  `DefaultKeyBinding.dict` and never invents key mappings of its own.

## Releases (maintainers)

Releases are cut by pushing a tag. They are not made on merge.

1. In a PR, set `version` in `deno.json` (for example `0.2.0`) and rename
   `## Unreleased` in `CHANGELOG.md` to `## 0.2.0`. Merge it.
2. Tag the merge commit and push the tag:

   ```sh
   git tag -a v0.2.0 -m "Qutty 0.2.0" && git push origin v0.2.0
   ```

The Release workflow checks that the tag matches `deno.json`, runs the tests,
then builds, signs and notarizes the Apple Silicon and Intel apps. It also
builds the Linux AppImage, `.deb` and tarball for x86_64 and arm64, installs
each one and runs the PTY self-test. It publishes the release with both `.dmg`
files, the Linux packages, their SHA-256 checksums and that version's changelog
section. A tag with a suffix (`v0.2.0-beta.1`) becomes a pre-release.

The Linux packages are best-effort. If they fail, the macOS apps are still
published. Re-run the failed Linux job, and the release job runs again and adds
the Linux files. A pull request that changes the Linux packaging (or a manual
run of the workflow) builds and checks the Linux packages and publishes nothing.

The macOS apps are signed with a Developer ID provisioning profile that the
release fetches from the App Store Connect API (Secure Enclave passkey keys).
See [docs/signing.md](docs/signing.md). A manual run of the Release workflow
with "signing check" ticked tests that chain without a tag.
