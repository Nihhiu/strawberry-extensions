# Strawberry Extensions Catalog

Official extension catalog and redirector for the Strawberry desktop app.

This repository does not contain extension code or release packages. It only publishes `catalog.json`, which tells the Strawberry app where to find the latest release of each official extension. The extension sources and release packages live in their own repositories.

## Default catalog URL

The Strawberry app consumes this catalog by default from:

```
https://raw.githubusercontent.com/Nihhiu/strawberry-extensions/main/catalog.json
```

## Catalog format

`catalog.json` is a JSON document with a single `extensions` array. Each entry redirects to one official extension release. There are two shapes:

Native sidecar packages per platform (current official extensions):

```json
{
  "extensions": [
    {
      "manifest": "https://raw.githubusercontent.com/Nihhiu/strawberry-extension-whatsapp/v0.4.0/manifest.json",
      "packages": {
        "windows-x64": {
          "url": "https://github.com/Nihhiu/strawberry-extension-whatsapp/releases/download/v0.4.0/whatsapp-0.4.0-x86_64-pc-windows-msvc.zip",
          "sha256": "<hex-encoded SHA-256 of the .zip>"
        },
        "linux-x64": {
          "url": "https://github.com/Nihhiu/strawberry-extension-whatsapp/releases/download/v0.4.0/whatsapp-0.4.0-x86_64-unknown-linux-gnu.zip",
          "sha256": "<hex-encoded SHA-256 of the .zip>"
        }
      }
    }
  ]
}
```

Single legacy package (older Node extensions):

```json
{
  "extensions": [
    {
      "manifest": "https://raw.githubusercontent.com/Nihhiu/strawberry-extension-whatsapp/v0.3.1/manifest.json",
      "packageUrl": "https://github.com/Nihhiu/strawberry-extension-whatsapp/releases/download/v0.3.1/whatsapp-0.3.1.zip",
      "packageSha256": "<hex-encoded SHA-256 of the .zip>"
    }
  ]
}
```

Each entry is a redirect to one official extension release:

| Field | Meaning |
| --- | --- |
| `manifest` | URL to the `manifest.json` of the release, served from the extension repo at its release tag. |
| `packages` | Map of host target to package `{ url, sha256 }`. The app picks the package matching the current machine; a target without an entry shows "no package for this platform". |
| `packageUrl` | Legacy single `.zip` URL, used by older releases that publish one package for all platforms. Applies to any host target. |
| `packageSha256` | Legacy SHA-256 of the single `.zip`. Entries using `packages` carry `sha256` per target instead. |

Host targets: `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`, `macos-arm64`, `macos-x64`.

URLs may be absolute or relative; relative URLs are resolved against the catalog URL. Entries are listed in the order defined by `extensions.json`. The app requires version 1.2.0 or newer to install entries that use `packages`.

## Official extensions

| Extension | Repository |
| --- | --- |
| WhatsApp | [`Nihhiu/strawberry-extension-whatsapp`](https://github.com/Nihhiu/strawberry-extension-whatsapp) |
| Signal | [`Nihhiu/strawberry-extension-signal`](https://github.com/Nihhiu/strawberry-extension-signal) |
| Instagram | [`Nihhiu/strawberry-extension-instagram`](https://github.com/Nihhiu/strawberry-extension-instagram) |
| Messenger | [`Nihhiu/strawberry-extension-messenger`](https://github.com/Nihhiu/strawberry-extension-messenger) |
| Telegram | [`Nihhiu/strawberry-extension-telegram`](https://github.com/Nihhiu/strawberry-extension-telegram) |

Each extension repository publishes GitHub Releases tagged `vX.Y.Z`. A release provides:

- `manifest.json` readable at `https://raw.githubusercontent.com/Nihhiu/<repo>/<tag>/manifest.json`
- one `.zip` asset per supported host target, for example `whatsapp-0.4.0-x86_64-pc-windows-msvc.zip` or `instagram-0.3.0-macos-arm64.zip`, containing `manifest.json`, the native sidecar binary (`server.exe` or `server`) and `LICENSE`

Older Node releases published a single unlabelled `.zip` containing `manifest.json`, `server.mjs` and `LICENSE`. WhatsApp and Signal still attach that legacy zip as a rollback artifact; it is ignored by the catalog when per-target zips are present.

## How the catalog is built

`scripts/build-catalog.mjs` (Node 20+, no external dependencies) reads `extensions.json` and, for each repository in order:

1. Requests `GET https://api.github.com/repos/<owner>/<repo>/releases/latest` (authenticating with `GITHUB_TOKEN` or `GH_TOKEN` when available).
2. Takes the release `tag_name` (for example `v0.4.0`) and inspects its `.zip` assets.
   - Assets whose filename ends with a host target suffix (`-windows-x64.zip`, `-x86_64-pc-windows-msvc.zip`, `-linux-x64.zip`, `-x86_64-unknown-linux-gnu.zip`, `-linux-arm64.zip`, `-aarch64-unknown-linux-gnu.zip`, `-macos-arm64.zip`, `-aarch64-apple-darwin.zip`, `-macos-x64.zip`, `-x86_64-apple-darwin.zip`, plus the Windows ARM64 variants) are treated as per-platform packages. Each becomes an entry under `packages` with its URL and SHA-256, ordered by host target. Unlabelled zips in the same release are ignored.
   - If there are no labelled assets, exactly one unlabelled zip is expected and emitted as legacy `packageUrl` / `packageSha256`. More than one unlabelled zip is an error.
3. Downloads each selected asset from its `browser_download_url` and computes its SHA-256.
4. Fetches `manifest.json` from the release tag and validates that it contains `id`, `name` and `version`, and that `version` equals the tag without the leading `v`.
5. Emits the `{ manifest, packages }` or `{ manifest, packageUrl, packageSha256 }` entry for that repository.

If a repository has no published release yet (HTTP 404), the script warns on stderr and keeps that repository's existing entry from `catalog.json` when there is one, or skips it otherwise. Any other API, network, asset or manifest error fails the run with a non-zero exit code.

`catalog.json` is always written with 2-space indentation and a trailing newline, in `extensions.json` order, and only when its contents change.

## How updates work

1. An extension repository publishes a new release tagged `vX.Y.Z` with per-platform `.zip` assets and `manifest.json`.
2. The [`Update extension catalog`](.github/workflows/update-catalog.yml) GitHub Actions workflow refreshes `catalog.json`. It runs every 6 hours, on manual dispatch, and on pushes to `main` that touch `extensions.json`, `scripts/**` or the workflow itself. The workflow runs `node scripts/build-catalog.mjs` and commits `catalog.json` when it changed.
3. The Strawberry app fetches `catalog.json`, sees that the extension's `manifest.version` is newer than the installed version, and offers an update. It downloads the package for its host target and verifies the SHA-256 before installing.

## Adding a new extension

1. Make sure the extension repository publishes releases following the conventions above: tags `vX.Y.Z`, a `manifest.json` at the tag with `id`, `name` and `version` matching the tag (without the leading `v`), and `.zip` assets named with a host target suffix (or a single unlabelled zip for a legacy Node package).
2. Add the repository name to the `repos` array in `extensions.json` (same `owner`). The order of `repos` is the order of entries in `catalog.json`.
3. Regenerate the catalog locally with `node scripts/build-catalog.mjs` and commit `extensions.json`, `catalog.json` and any script changes. Pushing to `main` also triggers the workflow.

## Local commands

Requires Node.js 20 or newer. There is nothing to install.

```sh
# Rebuild catalog.json from the latest releases
node scripts/build-catalog.mjs

# Verify catalog.json is up to date without writing it (exit 1 if it would change)
node scripts/build-catalog.mjs --check

# Show usage
node scripts/build-catalog.mjs --help
```

Set `GITHUB_TOKEN` (or `GH_TOKEN`) in the environment to raise the GitHub API rate limit or to read private repositories:

```sh
GITHUB_TOKEN=ghp_... node scripts/build-catalog.mjs
```

## Repository layout

```
LICENSE                                GNU General Public License v3.0
README.md                              This file
extensions.json                        Owner + ordered list of official extension repos
catalog.json                           Generated catalog consumed by the Strawberry app
scripts/build-catalog.mjs              Catalog generator (Node 20+, zero dependencies)
.github/workflows/update-catalog.yml   Scheduled/manual/push workflow that refreshes catalog.json
```

## License

[GPL-3.0](LICENSE)
