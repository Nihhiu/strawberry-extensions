# Strawberry Extensions Catalog

Official extension catalog and redirector for the Strawberry desktop app.

This repository does not contain extension code or release packages. It only publishes `catalog.json`, which tells the Strawberry app where to find the latest release of each official extension. The extension sources and release packages live in their own repositories.

## Default catalog URL

The Strawberry app consumes this catalog by default from:

```
https://raw.githubusercontent.com/Nihhiu/strawberry-extensions/main/catalog.json
```

## Catalog format

`catalog.json` is a JSON document with a single `extensions` array:

```json
{
  "extensions": [
    {
      "manifest": "https://raw.githubusercontent.com/Nihhiu/strawberry-extension-whatsapp/v0.1.0/manifest.json",
      "packageUrl": "https://github.com/Nihhiu/strawberry-extension-whatsapp/releases/download/v0.1.0/win32-x64-0.1.0.zip",
      "packageSha256": "<hex-encoded SHA-256 of the .zip>"
    }
  ]
}
```

Each entry is a redirect to one official extension release:

| Field | Meaning |
| --- | --- |
| `manifest` | URL to the `manifest.json` of the release, served from the extension repo at its release tag. |
| `packageUrl` | URL of the `.zip` package asset attached to the GitHub Release. |
| `packageSha256` | Hex-encoded SHA-256 of the `.zip` bytes, used by the app to verify the downloaded package. |

URLs may be absolute or relative; relative URLs are resolved against the catalog URL. Entries are listed in the order defined by `extensions.json`.

## Official extensions

| Extension | Repository |
| --- | --- |
| WhatsApp | [`Nihhiu/strawberry-extension-whatsapp`](https://github.com/Nihhiu/strawberry-extension-whatsapp) |
| Signal | [`Nihhiu/strawberry-extension-signal`](https://github.com/Nihhiu/strawberry-extension-signal) |
| Instagram | [`Nihhiu/strawberry-extension-instagram`](https://github.com/Nihhiu/strawberry-extension-instagram) |
| Messenger | [`Nihhiu/strawberry-extension-messenger`](https://github.com/Nihhiu/strawberry-extension-messenger) |

Each extension repository publishes GitHub Releases tagged `vX.Y.Z`. A release provides:

- `manifest.json` readable at `https://raw.githubusercontent.com/Nihhiu/<repo>/<tag>/manifest.json`
- a single `.zip` release asset (for example `<platform>-<X.Y.Z>.zip`) containing `manifest.json`, `server.mjs` and `LICENSE`

## How the catalog is built

`scripts/build-catalog.mjs` (Node 20+, no external dependencies) reads `extensions.json` and, for each repository in order:

1. Requests `GET https://api.github.com/repos/<owner>/<repo>/releases/latest` (authenticating with `GITHUB_TOKEN` or `GH_TOKEN` when available).
2. Takes the release `tag_name` (for example `v0.1.0`) and locates its `.zip` asset.
3. Downloads the asset from its `browser_download_url` and computes its SHA-256.
4. Fetches `manifest.json` from the release tag and validates that it contains `id`, `name` and `version`, and that `version` equals the tag without the leading `v`.
5. Emits the `{ manifest, packageUrl, packageSha256 }` entry for that repository.

If a repository has no published release yet (HTTP 404), the script warns on stderr and keeps that repository's existing entry from `catalog.json` when there is one, or skips it otherwise. Any other API, network, asset or manifest error fails the run with a non-zero exit code.

`catalog.json` is always written with 2-space indentation and a trailing newline, in `extensions.json` order, and only when its contents change.

## How updates work

1. An extension repository publishes a new release tagged `vX.Y.Z` with its `.zip` asset and `manifest.json`.
2. The [`Update extension catalog`](.github/workflows/update-catalog.yml) GitHub Actions workflow refreshes `catalog.json`. It runs every 6 hours, on manual dispatch, and on pushes to `main` that touch `extensions.json`, `scripts/**` or the workflow itself. The workflow runs `node scripts/build-catalog.mjs` and commits `catalog.json` when it changed.
3. The Strawberry app fetches `catalog.json`, sees that the extension's `manifest.version` is newer than the installed version, and offers an update. The downloaded `.zip` can be verified against `packageSha256`.

## Adding a new extension

1. Make sure the extension repository publishes releases following the conventions above: tags `vX.Y.Z`, a `manifest.json` at the tag with `id`, `name` and `version` matching the tag (without the leading `v`), and exactly one `.zip` asset per release.
2. Add the repository name to the `repos` array in `extensions.json` (same `owner`). The order of `repos` is the order of entries in `catalog.json`.
3. Regenerate the catalog locally with `node scripts/build-catalog.mjs` and commit both `extensions.json` and `catalog.json`. Pushing the change to `main` also triggers the workflow.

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
