#!/usr/bin/env node
/**
 * Builds catalog.json for the official Strawberry extension catalog.
 *
 * For each repository listed in extensions.json (in order), this script:
 *   1. Reads the latest GitHub Release.
 *   2. Finds the package .zip assets and computes their SHA-256.
 *        - Native sidecars publish one zip per platform, identified by a
 *          target suffix (e.g. `-windows-x64.zip` or `-x86_64-pc-windows-msvc.zip`).
 *          These become a `packages` map keyed by host target.
 *        - Older extensions publish one unlabelled zip, kept as `packageUrl`.
 *   3. Fetches manifest.json from the release tag and checks that its
 *      version matches the tag (tag without the leading "v").
 *   4. Emits { manifest, packages } or { manifest, packageUrl, packageSha256 }.
 *
 * Repositories with no published release yet (GitHub API 404) are skipped
 * with a warning; an existing catalog entry for that repository is kept.
 *
 * Usage:
 *   node scripts/build-catalog.mjs           # update catalog.json
 *   node scripts/build-catalog.mjs --check   # exit 1 if catalog.json would change
 *   node scripts/build-catalog.mjs --help
 *
 * Requires Node 20+ and no external dependencies.
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_API_BASE = "https://api.github.com";
export const DEFAULT_RAW_BASE = "https://raw.githubusercontent.com";

const USER_AGENT = "strawberry-catalog-builder";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS_PATH = path.join(REPO_ROOT, "extensions.json");
const CATALOG_PATH = path.join(REPO_ROOT, "catalog.json");

/** Host target order in emitted packages maps. */
export const TARGET_ORDER = [
  "windows-x64",
  "windows-arm64",
  "linux-x64",
  "linux-arm64",
  "macos-arm64",
  "macos-x64",
];

/** Release asset suffixes accepted for each host target. */
const TARGET_SUFFIXES = [
  ["-windows-x64.zip", "windows-x64"],
  ["-x86_64-pc-windows-msvc.zip", "windows-x64"],
  ["-windows-arm64.zip", "windows-arm64"],
  ["-aarch64-pc-windows-msvc.zip", "windows-arm64"],
  ["-linux-x64.zip", "linux-x64"],
  ["-x86_64-unknown-linux-gnu.zip", "linux-x64"],
  ["-linux-arm64.zip", "linux-arm64"],
  ["-aarch64-unknown-linux-gnu.zip", "linux-arm64"],
  ["-macos-arm64.zip", "macos-arm64"],
  ["-aarch64-apple-darwin.zip", "macos-arm64"],
  ["-macos-x64.zip", "macos-x64"],
  ["-x86_64-apple-darwin.zip", "macos-x64"],
];

const USAGE = `Usage: node scripts/build-catalog.mjs [options]

Builds catalog.json from the latest GitHub Release of every extension
repository listed in extensions.json.

Options:
  --check      Check whether catalog.json is up to date without writing it.
               Exits 1 when catalog.json would change, 0 when up to date.
  -h, --help   Show this help message.

Environment:
  GITHUB_TOKEN, GH_TOKEN   Optional GitHub token used for API requests
                           (recommended to avoid API rate limits).
`;

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

async function request(url, { headers = {}, label }) {
  try {
    return await fetch(url, { headers, redirect: "follow" });
  } catch (err) {
    const cause = err?.cause?.message || err?.message || String(err);
    throw new Error(`${label}: network error while requesting ${url}: ${cause}`);
  }
}

async function readErrorDetail(res) {
  const text = await res.text().catch(() => "");
  if (!text) return "";
  try {
    const data = JSON.parse(text);
    if (data && typeof data.message === "string") return data.message;
  } catch {
    // Not JSON; fall through to plain text.
  }
  return text.slice(0, 200);
}

/**
 * Fetch the latest release for a repository.
 * Returns null on HTTP 404 (repository or release not found yet).
 */
export async function fetchLatestRelease({ apiBase = DEFAULT_API_BASE, owner, repo, token = "" }) {
  const label = `${owner}/${repo}`;
  const url = `${trimTrailingSlash(apiBase)}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": USER_AGENT,
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await request(url, { headers, label });
  if (res.status === 404) {
    await res.arrayBuffer().catch(() => {});
    return null;
  }
  if (!res.ok) {
    const detail = await readErrorDetail(res);
    const rateLimited = res.headers.get("x-ratelimit-remaining") === "0";
    let message = `${label}: GitHub API returned HTTP ${res.status} for ${url}`;
    if (detail) message += `: ${detail}`;
    if (rateLimited) {
      message += token
        ? " (GitHub API rate limit exhausted)"
        : " (GitHub API rate limit exhausted; set GITHUB_TOKEN to raise it)";
    }
    throw new Error(message);
  }

  try {
    return await res.json();
  } catch (err) {
    throw new Error(`${label}: GitHub API returned invalid JSON for ${url}: ${err.message}`);
  }
}

/** Validate a release manifest against its release tag. */
export function validateManifest(manifest, { owner, repo, tag }) {
  const label = `${owner}/${repo}@${tag}`;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${label}: manifest.json must be a JSON object`);
  }
  for (const field of ["id", "name", "version"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      throw new Error(`${label}: manifest.json is missing a non-empty "${field}" field`);
    }
  }
  const expectedVersion = tag.startsWith("v") ? tag.slice(1) : tag;
  if (manifest.version.trim() !== expectedVersion) {
    throw new Error(
      `${label}: manifest.json version "${manifest.version}" does not match release tag "${tag}" (expected "${expectedVersion}")`,
    );
  }
  return manifest;
}

/** Download a package and return its SHA-256 as lowercase hex. */
async function downloadSha256(url, label) {
  const res = await request(url, { headers: { "User-Agent": USER_AGENT }, label });
  if (!res.ok) {
    const detail = await readErrorDetail(res);
    throw new Error(
      `${label}: failed to download package from ${url} (HTTP ${res.status}${detail ? `: ${detail}` : ""})`,
    );
  }
  let bytes;
  try {
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new Error(`${label}: failed while downloading package from ${url}: ${err.message}`);
  }
  if (bytes.length === 0) {
    throw new Error(`${label}: downloaded package from ${url} is empty`);
  }
  return createHash("sha256").update(bytes).digest("hex");
}

/** Map a release zip filename to its host target, or undefined when unlabelled. */
export function targetForZip(name) {
  const lower = name.toLowerCase();
  for (const [suffix, target] of TARGET_SUFFIXES) {
    if (lower.endsWith(suffix)) return target;
  }
  return undefined;
}

function assetUrl(asset) {
  return typeof asset.browser_download_url === "string" ? asset.browser_download_url.trim() : "";
}

/** Resolve the catalog entry for one repository from its latest release. */
async function resolveEntry({
  apiBase,
  rawBase,
  owner,
  repo,
  token,
  existingEntry,
  log,
  warn,
}) {
  const label = `${owner}/${repo}`;
  const resolvedRelease = await fetchLatestRelease({ apiBase, owner, repo, token });

  if (!resolvedRelease) {
    if (existingEntry) {
      warn(`${label}: no published release found (HTTP 404); keeping existing catalog entry.`);
      return existingEntry;
    }
    warn(`${label}: no published release found (HTTP 404); skipping.`);
    return null;
  }

  const tag =
    typeof resolvedRelease.tag_name === "string" ? resolvedRelease.tag_name.trim() : "";
  if (!tag) throw new Error(`${label}: latest release has no tag_name`);

  const assets = Array.isArray(resolvedRelease.assets) ? resolvedRelease.assets : [];
  const zipAssets = assets.filter(
    (asset) => asset && typeof asset.name === "string" && asset.name.toLowerCase().endsWith(".zip"),
  );
  if (zipAssets.length === 0) {
    const names = assets.map((asset) => asset?.name).filter(Boolean).join(", ") || "none";
    throw new Error(`${label}: release ${tag} has no .zip asset (found assets: ${names})`);
  }

  const targetAssets = new Map();
  const unlabelledAssets = [];
  for (const asset of zipAssets) {
    const target = targetForZip(asset.name);
    if (!target) {
      unlabelledAssets.push(asset);
      continue;
    }
    if (targetAssets.has(target)) {
      const names = [targetAssets.get(target).asset.name, asset.name].join(", ");
      throw new Error(
        `${label}: release ${tag} has multiple .zip assets for ${target} (${names})`,
      );
    }
    const url = assetUrl(asset);
    if (!url) {
      throw new Error(
        `${label}: release ${tag} asset "${asset.name}" for ${target} has no browser_download_url`,
      );
    }
    targetAssets.set(target, {
      asset,
      url,
      sha256: await downloadSha256(url, `${label}@${tag}`),
    });
  }

  let packageFields;
  if (targetAssets.size > 0) {
    if (unlabelledAssets.length > 0) {
      warn(
        `${label}: ignoring unlabelled .zip asset(s) (${unlabelledAssets
          .map((asset) => asset.name)
          .join(", ")}) because per-platform assets are present.`,
      );
    }
    const packages = {};
    for (const target of TARGET_ORDER) {
      const entry = targetAssets.get(target);
      if (entry) packages[target] = { url: entry.url, sha256: entry.sha256 };
    }
    packageFields = { packages };
  } else if (unlabelledAssets.length === 1) {
    const asset = unlabelledAssets[0];
    const url = assetUrl(asset);
    if (!url) {
      throw new Error(
        `${label}: release ${tag} .zip asset "${asset.name}" has no browser_download_url`,
      );
    }
    packageFields = {
      packageUrl: url,
      packageSha256: await downloadSha256(url, `${label}@${tag}`),
    };
  } else {
    const names = unlabelledAssets.map((asset) => asset.name).join(", ");
    throw new Error(
      `${label}: release ${tag} has multiple unlabelled .zip assets (${names}); label packages with a host target suffix or attach a single zip`,
    );
  }

  const manifestPath = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(tag)}/manifest.json`;
  const manifestUrl = `https://raw.githubusercontent.com/${manifestPath}`;
  const manifestFetchUrl = `${trimTrailingSlash(rawBase)}/${manifestPath}`;

  const res = await request(manifestFetchUrl, {
    headers: { "User-Agent": USER_AGENT },
    label,
  });
  if (!res.ok) {
    await res.arrayBuffer().catch(() => {});
    throw new Error(
      `${label}: failed to fetch manifest.json for ${tag} from ${manifestFetchUrl} (HTTP ${res.status})`,
    );
  }
  let manifest;
  try {
    manifest = await res.json();
  } catch (err) {
    throw new Error(`${label}: manifest.json for ${tag} is not valid JSON: ${err.message}`);
  }
  validateManifest(manifest, { owner, repo, tag });

  if (packageFields.packages) {
    const summary = Object.entries(packageFields.packages)
      .map(([target, pkg]) => `${target}=${pkg.sha256}`)
      .join(", ");
    log(`${label}: resolved ${tag} [${summary}]`);
  } else {
    log(`${label}: resolved ${tag} (sha256 ${packageFields.packageSha256})`);
  }
  return { manifest: manifestUrl, ...packageFields };
}

/** Whether an existing catalog entry points at the given repository. */
export function isEntryForRepo(entry, owner, repo) {
  if (!entry || typeof entry !== "object") return false;
  const manifestPrefix = `https://raw.githubusercontent.com/${owner}/${repo}/`.toLowerCase();
  const packagePrefix = `https://github.com/${owner}/${repo}/releases/`.toLowerCase();
  const manifest = typeof entry.manifest === "string" ? entry.manifest.toLowerCase() : "";
  if (manifest.startsWith(manifestPrefix)) return true;
  if (typeof entry.packageUrl === "string" && entry.packageUrl.toLowerCase().startsWith(packagePrefix)) {
    return true;
  }
  if (entry.packages && typeof entry.packages === "object" && !Array.isArray(entry.packages)) {
    for (const pkg of Object.values(entry.packages)) {
      if (pkg && typeof pkg.url === "string" && pkg.url.toLowerCase().startsWith(packagePrefix)) {
        return true;
      }
    }
  }
  return false;
}

export function formatCatalog(entries) {
  return `${JSON.stringify({ extensions: entries }, null, 2)}\n`;
}

export async function readExtensionsConfig(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    throw new Error(`Cannot read extensions.json (${filePath}): ${err.message}`);
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    throw new Error(`extensions.json is not valid JSON: ${err.message}`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error('extensions.json must be an object like { "owner": "Nihhiu", "repos": ["..."] }');
  }
  const owner = typeof config.owner === "string" ? config.owner.trim() : "";
  if (!/^[A-Za-z0-9._-]+$/.test(owner) || owner === "." || owner === "..") {
    throw new Error('extensions.json: "owner" must be a non-empty GitHub owner name');
  }
  if (!Array.isArray(config.repos)) {
    throw new Error('extensions.json: "repos" must be an array of repository names');
  }
  const seen = new Set();
  const repos = [];
  for (const [index, value] of config.repos.entries()) {
    if (typeof value !== "string" || !/^[A-Za-z0-9._-]+$/.test(value) || value === "." || value === "..") {
      throw new Error(`extensions.json: repos[${index}] is not a valid repository name`);
    }
    const key = value.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`extensions.json: duplicate repository "${value}"`);
    }
    seen.add(key);
    repos.push(value);
  }
  return { owner, repos };
}

export async function readCatalogEntries(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return [];
    throw new Error(`Cannot read catalog.json (${filePath}): ${err.message}`);
  }
  if (raw.trim() === "") return [];
  let catalog;
  try {
    catalog = JSON.parse(raw);
  } catch (err) {
    throw new Error(`catalog.json is not valid JSON: ${err.message}`);
  }
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog) || !Array.isArray(catalog.extensions)) {
    throw new Error('catalog.json must be an object with an "extensions" array');
  }
  return catalog.extensions;
}

async function readTextIfExists(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw new Error(`Cannot read catalog.json (${filePath}): ${err.message}`);
  }
}

/**
 * Build the catalog contents from extensions.json.
 * Returns { output, entries } without writing anything to disk.
 */
export async function buildCatalog({
  rootDir = REPO_ROOT,
  apiBase = DEFAULT_API_BASE,
  rawBase = DEFAULT_RAW_BASE,
  token = "",
  log = console.log,
  warn = console.warn,
} = {}) {
  const config = await readExtensionsConfig(path.join(rootDir, "extensions.json"));
  const currentEntries = await readCatalogEntries(path.join(rootDir, "catalog.json"));
  const entries = [];

  for (const repo of config.repos) {
    const existingEntry =
      currentEntries.find((entry) => isEntryForRepo(entry, config.owner, repo)) ?? null;
    const entry = await resolveEntry({
      apiBase,
      rawBase,
      owner: config.owner,
      repo,
      token,
      existingEntry,
      log,
      warn,
    });
    if (entry) entries.push(entry);
  }

  return { output: formatCatalog(entries), entries };
}

async function main(argv) {
  let check = false;
  for (const arg of argv.slice(2)) {
    if (arg === "--check") {
      check = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE);
      return 0;
    } else {
      console.error(`Unknown option: ${arg}\n`);
      process.stderr.write(USAGE);
      return 2;
    }
  }

  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  const { output, entries } = await buildCatalog({ token });
  const current = await readTextIfExists(CATALOG_PATH);
  const summary = `${entries.length} extension${entries.length === 1 ? "" : "s"}`;

  if (current === output) {
    console.log(`catalog.json is up to date (${summary}).`);
    return 0;
  }

  if (check) {
    console.error("catalog.json is out of date; run `node scripts/build-catalog.mjs` to update it.");
    return 1;
  }

  await writeFile(CATALOG_PATH, output, "utf8");
  console.log(`Wrote catalog.json (${summary}).`);
  return 0;
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    const entry = pathToFileURL(path.resolve(process.argv[1])).href;
    return process.platform === "win32"
      ? entry.toLowerCase() === import.meta.url.toLowerCase()
      : entry === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
