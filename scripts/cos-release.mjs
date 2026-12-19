import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { appendFileSync, createReadStream, openAsBlob } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { daemonAssetNames, releaseAssetNames } from "./release-assets.mjs";

// The bucket ait-release uploads to. AIT Server routes files/v<version>/<name> to this layout,
// so objects sit at v<version>/<name> with no key prefix.
const COS_ORIGIN = "https://ait-release-1251719274.cos.ap-shanghai.myqcloud.com";
// Accelerate object uploads only. The bucket versioning check needs the regional endpoint.
const COS_UPLOAD_ORIGIN = "https://ait-release-1251719274.cos.accelerate.myqcloud.com";
// The bucket's default domain refuses to serve APKs; downloads go through the bound domain.
const PUBLIC_ORIGIN = "https://download.aitapp.cn";
const MANIFEST = "latest-macos.json";
// AIT Server rejects a larger manifest.
const MANIFEST_LIMIT = 16 * 1024;
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ATTEMPTS = 3;
const RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 30 * 60_000;

// COS reserves only -_.~ ; encodeURIComponent also leaves !'()* unescaped.
const encode = (value) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export function cosAuthorization({
  method,
  pathname,
  query = {},
  headers = {},
  secretId,
  secretKey,
  now = Date.now(),
}) {
  const pairs = (values) =>
    Object.entries(values)
      .map(([name, value]) => [encode(name).toLowerCase(), encode(String(value))])
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const join = (items) => items.map(([name, value]) => `${name}=${value}`).join("&");
  const names = (items) => items.map(([name]) => name).join(";");
  const [parameters, signed] = [pairs(query), pairs(headers)];
  const seconds = Math.floor(now / 1000);
  // Starts a minute early to tolerate clock skew between the runner and COS.
  const keyTime = `${seconds - 60};${seconds + 3600}`;
  const request = `${method.toLowerCase()}\n${pathname}\n${join(parameters)}\n${join(signed)}\n`;
  const signKey = createHmac("sha1", secretKey).update(keyTime).digest("hex");
  const signature = createHmac("sha1", signKey)
    .update(`sha1\n${keyTime}\n${createHash("sha1").update(request).digest("hex")}\n`)
    .digest("hex");
  return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=${names(signed)}&q-url-param-list=${names(parameters)}&q-signature=${signature}`;
}

// Network failures, timeouts, throttling and server errors are worth another attempt.
const transient = (message) => Object.assign(new Error(message), { transient: true });

async function send(fetch, url, init, label) {
  try {
    return await fetch(url, { redirect: "error", ...init });
  } catch (error) {
    throw transient(`${label} failed: ${error.cause?.message ?? error.message}`);
  }
}

async function retry(sleep, action) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      if (!error.transient || attempt >= ATTEMPTS) throw error;
      await sleep(RETRY_MS);
    }
  }
}

function cosClient({ secretId, secretKey, token, fetch, now }) {
  return async function request(method, key, { query = {}, headers = {}, body, missing } = {}) {
    const url = new URL(`/${key}`, method === "PUT" ? COS_UPLOAD_ORIGIN : COS_ORIGIN);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const sent = { ...headers, ...(token ? { "x-cos-security-token": token } : {}) };
    const authorization = cosAuthorization({
      method,
      pathname: url.pathname,
      query,
      headers: { host: url.host, ...sent },
      secretId,
      secretKey,
      now: now(),
    });
    const label = `COS ${method} /${key}`;
    const response = await send(
      fetch,
      url,
      {
        method,
        headers: { ...sent, Authorization: authorization },
        body,
        signal: AbortSignal.timeout(body ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      },
      label,
    );
    if (response.ok) return response;
    const text = await response.text().catch(() => "");
    if (missing && response.status === 404) return null;
    // Only the status, error code and request id are logged; never request headers.
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? "no error code";
    const id = response.headers.get("x-cos-request-id") ?? "unknown";
    const message = `${label} returned ${response.status} ${code} (request ${id})`;
    if (response.status === 429 || response.status >= 500) throw transient(message);
    throw new Error(message);
  };
}

async function describe(file) {
  const hashes = ["sha256", "sha512", "md5"].map((algorithm) => createHash(algorithm));
  for await (const chunk of createReadStream(file)) for (const hash of hashes) hash.update(chunk);
  const [sha256, sha512, md5] = hashes.map((hash, index) =>
    hash.digest(index === 0 ? "hex" : "base64"),
  );
  return { file, size: (await stat(file)).size, sha256, sha512, md5 };
}

export function parseChecksums(text) {
  const sums = new Map();
  for (const line of text.split("\n").filter(Boolean)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line);
    assert(match && !sums.has(match[2]), "SHA256SUMS has an invalid or duplicate entry");
    sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

// A stable X.Y.Z outranks its own X.Y.Z-beta.N, which older orchestration may have published.
function betaOrder(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/.exec(version);
  assert(match, `COS beta channel holds an invalid version: ${version}`);
  return [match[1], match[2], match[3], match[4] ? 0 : 1, match[4] ?? 0].map(Number);
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// The builder's updater metadata with every file checked against the release and its paths
// rewritten to the files/v<version>/<name> route that AIT Server redirects by region.
export function betaChannel({ version, updater, files }) {
  assert.match(version, STABLE, "COS beta delivery needs a stable X.Y.Z version");
  assert(isObject(updater), "latest-mac.yml is not an updater manifest");
  const info = structuredClone(updater);
  assert(
    info.version === version && Array.isArray(info.files) && info.files.length > 0,
    "latest-mac.yml version or file list does not match the release",
  );
  assert(
    typeof info.releaseDate === "string" &&
      /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(info.releaseDate) &&
      !Number.isNaN(Date.parse(info.releaseDate)),
    "latest-mac.yml has no valid releaseDate",
  );
  const listed = new Map();
  for (const item of info.files) {
    const name = item?.url;
    assert(
      files.has(name) && !listed.has(name) && /\.(?:zip|dmg)$/.test(name),
      `latest-mac.yml lists a file that is missing, repeated or not an installer: ${name}`,
    );
    assert.equal(item.size, files.get(name).size, `Updater size mismatch: ${name}`);
    assert.equal(item.sha512, files.get(name).sha512, `Updater checksum mismatch: ${name}`);
    listed.set(name, item);
    item.url = `files/v${version}/${name}`;
  }
  const zip = `Ait-${version}-macos-arm64.zip`;
  assert(listed.has(zip), "macOS auto-update needs the ZIP in latest-mac.yml");
  const primary = info.path ?? zip;
  assert(listed.has(primary), "latest-mac.yml path is not among its files");
  const { sha512 } = listed.get(primary);
  assert.equal(info.sha512 ?? sha512, sha512, "latest-mac.yml top-level checksum mismatch");
  return Object.assign(info, { path: `files/v${version}/${primary}`, sha512 });
}

// Replaces channels.beta only: the stable version, the manual download entry, channels.latest
// and any other field keep their values.
export function buildBetaManifest({ channel, previous }) {
  assert(isObject(previous), "The COS manifest is not a JSON object");
  const manifest = structuredClone(previous);
  assert(
    STABLE.test(manifest.version) && manifest.macos?.cos_url && manifest.macos?.github_url,
    "The COS manifest has no stable download entry yet; publish a stable version first",
  );
  const { version } = channel;
  const channels = (manifest.channels ??= {});
  assert(
    isObject(channels) && isObject(channels.latest ?? {}) && isObject(channels.beta ?? {}),
    "The COS manifest channels are malformed",
  );
  const held = channels.beta?.version;
  if (held !== undefined) {
    const [current, next] = [betaOrder(String(held)), betaOrder(version)];
    const difference = current.map((part, index) => part - next[index]).find((part) => part !== 0);
    assert(!(difference > 0), `COS beta channel already points at the newer ${held}`);
  }
  channels.beta = { ...channels.beta, ...channel };
  const body = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  assert(body.length <= MANIFEST_LIMIT, "The COS manifest exceeds the server's 16 KiB limit");
  return body;
}

function requireSameObject(headers, { key, size, sha256 }) {
  assert(
    headers.get("content-length") === String(size) && headers.get("x-cos-meta-sha256") === sha256,
    `COS already holds a different ${key}; the existing object is kept`,
  );
}

async function checkPublicDownload(fetch, asset) {
  const url = `${PUBLIC_ORIGIN}/${asset.key}`;
  const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const head = await send(fetch, url, { method: "HEAD", signal: signal() }, `HEAD ${url}`);
  assert.equal(head.status, 200, `Anonymous HEAD ${url} returned ${head.status}`);
  requireSameObject(head.headers, asset);
  const ranged = await send(
    fetch,
    url,
    { headers: { Range: "bytes=0-0" }, signal: signal() },
    `GET ${url}`,
  );
  const first = Buffer.from(await ranged.arrayBuffer());
  const local = Buffer.from(await (await openAsBlob(asset.file)).slice(0, 1).arrayBuffer());
  assert(
    ranged.status === 206 &&
      ranged.headers.get("content-range") === `bytes 0-0/${asset.size}` &&
      first.equals(local),
    `Anonymous single-range download of ${url} failed`,
  );
}

export async function mirrorRelease({
  directory,
  version,
  credentials,
  fetch = globalThis.fetch,
  sleep = delay,
  now = Date.now,
  log = console.log,
}) {
  assert.match(version, STABLE, "COS beta delivery needs a stable X.Y.Z version");
  assert(credentials.secretId && credentials.secretKey, "COS credentials are not configured");
  const sums = parseChecksums(await readFile(path.join(directory, "SHA256SUMS"), "utf8"));
  const [dmg, zip, updaterName] = releaseAssetNames("mac", version);
  const [apk] = releaseAssetNames("android", version);
  const desktop = [dmg, zip, `${zip}.blockmap`, `${dmg}.blockmap`, ...daemonAssetNames(version)];
  // The Google-signed APK is attached late and only to stable releases that reached Play.
  const names = [...desktop, ...(sums.has(apk) ? [apk] : [])];
  const assets = new Map();
  for (const name of [...names, updaterName]) {
    assert(sums.has(name), `SHA256SUMS does not list ${name}`);
    const asset = await describe(path.join(directory, name));
    assert(asset.size > 0, `Empty release asset: ${name}`);
    assert.equal(asset.sha256, sums.get(name), `${name} differs from SHA256SUMS`);
    assets.set(name, { ...asset, name, key: `v${version}/${name}` });
  }
  const { parse } = await import("yaml");
  const updater = parse(await readFile(assets.get(updaterName).file, "utf8"));
  // Inconsistent updater metadata fails here, before anything is uploaded.
  const channel = betaChannel({ version, updater, files: assets });

  const cos = cosClient({ ...credentials, fetch, now });
  const status = await retry(sleep, async () => {
    const response = await cos("GET", "", { query: { versioning: "" } });
    return /<Status>([^<]*)<\/Status>/.exec(await response.text())?.[1] ?? "";
  });
  // COS ignores x-cos-forbid-overwrite on a versioned bucket, which would let a rerun replace
  // installers that clients already verify against published checksums.
  assert(status === "", `The COS bucket has versioning ${status}; refusing to upload`);

  const results = [];
  const mirror = async (name) => {
    const asset = assets.get(name);
    const state = await retry(sleep, async () => {
      const existing = await cos("HEAD", asset.key, { missing: true });
      if (existing) {
        requireSameObject(existing.headers, asset);
        return "already-present";
      }
      await cos("PUT", asset.key, {
        body: await openAsBlob(asset.file),
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${name}"`,
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-MD5": asset.md5,
          "x-cos-acl": "public-read",
          "x-cos-forbid-overwrite": "true",
          "x-cos-meta-sha256": asset.sha256,
          "x-cos-meta-release-version": version,
        },
      });
      requireSameObject((await cos("HEAD", asset.key)).headers, asset);
      return "uploaded";
    });
    await retry(sleep, () => checkPublicDownload(fetch, asset));
    const result = {
      name,
      status: state,
      url: `${PUBLIC_ORIGIN}/${asset.key}`,
      size: asset.size,
      sha256: asset.sha256,
    };
    log(`${state}: ${result.url}`);
    results.push(result);
  };
  for (const name of desktop) await mirror(name);

  // The pointer moves only after every file it names is publicly downloadable.
  const previous = await retry(sleep, async () => {
    const response = await cos("GET", MANIFEST);
    const text = await response.text();
    assert(Buffer.byteLength(text) <= MANIFEST_LIMIT, "The current COS manifest exceeds 16 KiB");
    return JSON.parse(text);
  });
  const body = buildBetaManifest({ channel, previous });
  const sha256 = createHash("sha256").update(body).digest("hex");
  const url = `${PUBLIC_ORIGIN}/${MANIFEST}`;
  await retry(sleep, async () => {
    await cos("PUT", MANIFEST, {
      body,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "Content-MD5": createHash("md5").update(body).digest("base64"),
        "x-cos-acl": "public-read",
        "x-cos-meta-sha256": sha256,
        "x-cos-meta-release-version": previous.version,
        "x-cos-meta-update-channel": "beta",
        "x-cos-meta-channel-version": version,
      },
    });
    const published = await send(
      fetch,
      url,
      { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      `GET ${url}`,
    );
    const served = Buffer.from(await published.arrayBuffer());
    assert(
      published.status === 200 && served.equals(body),
      "The public COS manifest differs from the one just written",
    );
    assert(
      published.headers.get("content-type")?.split(";")[0] === "application/json" &&
        /(?:^|,)\s*no-cache\s*(?:,|$)/i.test(published.headers.get("cache-control") ?? ""),
      "The public COS manifest is not served as uncached application/json",
    );
  });
  log(`beta channel -> ${version}: ${url}`);
  const manifest = { url, sha256, size: body.length, beta: version, stable: previous.version };

  // Mirrored last: a failed APK must not hold back the desktop beta channel.
  if (names.includes(apk)) await mirror(apk);
  return { version, manifest, assets: results };
}

async function main() {
  const [version, directory] = process.argv.slice(2);
  assert(version && directory, "Usage: cos-release.mjs VERSION DIRECTORY");
  const result = await mirrorRelease({
    directory,
    version,
    credentials: {
      secretId: process.env.COS_SECRET_ID,
      secretKey: process.env.COS_SECRET_KEY,
      token: process.env.COS_TOKEN,
    },
  });
  console.log(JSON.stringify(result, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "## Ait COS beta delivery",
      `- Beta channel: ${result.manifest.beta} (stable stays ${result.manifest.stable})`,
      `- Manifest: ${result.manifest.url}`,
      ...result.assets.map((asset) => `- ${asset.status}: ${asset.url} (\`${asset.sha256}\`)`),
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
