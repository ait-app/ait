import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { betaChannel, buildBetaManifest, cosAuthorization, mirrorRelease } from "./cos-release.mjs";

const COS = "https://ait-release-1251719274.cos.ap-shanghai.myqcloud.com";
const UPLOAD = "https://ait-release-1251719274.cos.accelerate.myqcloud.com";
const PUBLIC = "https://download.aitapp.cn";
const version = "0.3.3";
const [dmg, zip] = [`Ait-${version}-macos-arm64.dmg`, `Ait-${version}-macos-arm64.zip`];
const daemons = ["linux-x64", "macos-arm64"].map(
  (target) => `Ait-${version}-daemon-${target}.tar.gz`,
);
const desktop = [dmg, zip, `${zip}.blockmap`, `${dmg}.blockmap`, ...daemons];
const apk = `Ait-${version}-android.apk`;
const credentials = {
  secretId: "AKIDEXAMPLEEXAMPLEEXAMPLE",
  secretKey: "exampleSecretKeyExampleSecretKey",
};
const hash = (algorithm, encoding, value) => createHash(algorithm).update(value).digest(encoding);

// Expected signatures come from the official cos-python-sdk-v5 1.9.44 CosS3Auth with the same
// placeholder key, a one-hour expiry and the clock fixed at 1800000000.
test("request signatures match the official COS SDK", () => {
  const sign = (request) =>
    cosAuthorization({ ...credentials, now: 1_800_000_000_000, ...request });
  const prefix =
    "q-sign-algorithm=sha1&q-ak=AKIDEXAMPLEEXAMPLEEXAMPLE&q-sign-time=1799999940;1800003600&q-key-time=1799999940;1800003600&q-header-list=";
  const host = "ait-release-1251719274.cos.ap-shanghai.myqcloud.com";
  assert.equal(
    sign({ method: "HEAD", pathname: `/v0.3.3/${dmg}`, headers: { host } }),
    `${prefix}host&q-url-param-list=&q-signature=7103d1f8143417e25033eb8c0eef3bf6cc2e4d63`,
  );
  assert.equal(
    sign({ method: "GET", pathname: "/", query: { versioning: "" }, headers: { host } }),
    `${prefix}host&q-url-param-list=versioning&q-signature=51a448e178f9a738d1260f6c3deb094b3435d9a1`,
  );
  assert.equal(
    sign({
      method: "PUT",
      pathname: `/v0.3.3/${dmg}`,
      headers: {
        host,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${dmg}"`,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-MD5": "1B2M2Y8AsgTpgAmY7PhCfg==",
        "x-cos-acl": "public-read",
        "x-cos-forbid-overwrite": "true",
        "x-cos-meta-sha256": "3e930947766f1a7619bfb54ead919d92a0f604f10f63cd951dd14ccb6db0435b",
        "x-cos-meta-release-version": "0.3.3",
        "x-cos-security-token": "token+with/special=chars(!*')~",
      },
    }),
    `${prefix}cache-control;content-disposition;content-md5;content-type;host;x-cos-acl;x-cos-forbid-overwrite;x-cos-meta-release-version;x-cos-meta-sha256;x-cos-security-token&q-url-param-list=&q-signature=d1680271dfd7f14e3079098d4ca74a019252a540`,
  );
});

const contents = Object.fromEntries([...desktop, apk].map((name) => [name, `bytes of ${name}`]));
const files = new Map(
  Object.entries(contents).map(([name, value]) => [
    name,
    { size: value.length, sha512: hash("sha512", "base64", value) },
  ]),
);
const updater = () => ({
  version,
  files: [zip, dmg].map((url) => ({ url, ...files.get(url) })),
  path: zip,
  sha512: files.get(zip).sha512,
  releaseDate: "2026-12-01T15:25:16.237Z",
});
const published = () => ({
  channels: {
    latest: { version: "0.3.0", path: "files/v0.3.0/Ait-0.3.0-macos-arm64.zip" },
    beta: { version: "0.3.2", rolloutHours: 6 },
  },
  version: "0.3.0",
  macos: { cos_url: `${PUBLIC}/v0.3.0/a.dmg`, github_url: "https://github.com/a.dmg" },
  note: "kept",
});

test("the beta channel carries the builder metadata on the server's file route", () => {
  const channel = betaChannel({ version, updater: updater(), files });
  assert.deepEqual(channel, {
    version,
    files: [zip, dmg].map((name) => ({ url: `files/v0.3.3/${name}`, ...files.get(name) })),
    path: `files/v0.3.3/${zip}`,
    sha512: files.get(zip).sha512,
    releaseDate: "2026-12-01T15:25:16.237Z",
  });
  const broken = (change, pattern) => {
    const value = updater();
    change(value);
    assert.throws(() => betaChannel({ version, updater: value, files }), pattern);
  };
  broken((value) => (value.version = "0.3.4"), /version or file list/);
  broken((value) => (value.files[0].size += 1), /size mismatch/);
  broken((value) => (value.files[1].sha512 = "AAAA"), /checksum mismatch/);
  broken((value) => value.files.shift(), /needs the ZIP/);
  broken((value) => (value.files[0].url = daemons[0]), /not an installer/);
  broken((value) => (value.sha512 = files.get(dmg).sha512), /top-level checksum/);
  broken((value) => (value.releaseDate = "2026-12-01"), /releaseDate/);
  assert.throws(
    () => betaChannel({ version: "0.3.3-beta.1", updater: updater(), files }),
    /X\.Y\.Z/,
  );
});

test("publishing beta leaves the stable entry, latest channel and other fields alone", () => {
  const channel = betaChannel({ version, updater: updater(), files });
  const previous = published();
  const manifest = JSON.parse(buildBetaManifest({ channel, previous }));
  assert.deepEqual(manifest, {
    ...published(),
    channels: { latest: published().channels.latest, beta: { rolloutHours: 6, ...channel } },
  });
  assert.deepEqual(previous, published());
  assert.deepEqual(Object.keys(manifest), ["channels", "version", "macos", "note"]);
});

test("publishing beta never moves the channel backwards or invents a stable entry", () => {
  const channel = betaChannel({ version, updater: updater(), files });
  const withBeta = (held) => {
    const previous = published();
    previous.channels.beta.version = held;
    return () => buildBetaManifest({ channel, previous });
  };
  for (const held of ["0.3.3", "0.3.3-beta.2", "0.2.9"]) assert.doesNotThrow(withBeta(held));
  for (const held of ["0.3.4", "0.3.4-beta.1", "0.10.0"])
    assert.throws(withBeta(held), /already points at the newer/);
  assert.throws(withBeta("latest"), /invalid version/);
  const { version: _, ...unversioned } = published();
  assert.throws(() => buildBetaManifest({ channel, previous: unversioned }), /stable download/);
  const { macos: __, ...entryless } = published();
  assert.throws(() => buildBetaManifest({ channel, previous: entryless }), /stable download/);
  assert.throws(
    () => buildBetaManifest({ channel, previous: { ...published(), channels: [] } }),
    /malformed/,
  );
});

// An in-memory bucket: signed requests on the COS endpoint, anonymous reads on the public domain.
function bucket({ versioning = "", objects = {} } = {}) {
  const store = new Map(Object.entries(objects));
  const requests = [];
  const metadata = (object) => ({
    "content-length": String(object.body.length),
    ...object.headers,
  });
  async function fetch(input, init = {}) {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    const key = decodeURIComponent(url.pathname.slice(1));
    const object = store.get(key);
    requests.push({ origin: url.origin, method, key, headers });
    if (url.origin === PUBLIC) {
      assert.equal(headers.get("authorization"), null, "credentials sent to the public domain");
      if (!object) return new Response(null, { status: 404 });
      if (method === "HEAD") return new Response(null, { headers: metadata(object) });
      if (headers.get("range") !== "bytes=0-0")
        return new Response(object.body, { headers: metadata(object) });
      return new Response(object.body.subarray(0, 1), {
        status: 206,
        headers: { "content-range": `bytes 0-0/${object.body.length}` },
      });
    }
    assert.equal(url.origin, method === "PUT" ? UPLOAD : COS);
    const signed = Object.fromEntries(
      headers
        .get("authorization")
        .match(/q-header-list=([^&]*)/)[1]
        .split(";")
        .map((name) => [name, name === "host" ? url.host : headers.get(name)]),
    );
    assert.equal(
      headers.get("authorization"),
      cosAuthorization({
        ...credentials,
        method,
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: signed,
        now: 1_800_000_000_000,
      }),
      `bad signature for ${method} /${key}`,
    );
    if (url.searchParams.has("versioning")) {
      const status = versioning ? `<Status>${versioning}</Status>` : "";
      return new Response(`<VersioningConfiguration>${status}</VersioningConfiguration>`);
    }
    if (method === "PUT") {
      if (object && headers.get("x-cos-forbid-overwrite") === "true")
        return new Response("<Error><Code>FileAlreadyExists</Code></Error>", { status: 409 });
      const body = Buffer.from(await new Response(init.body).arrayBuffer());
      assert.equal(headers.get("content-md5"), hash("md5", "base64", body));
      store.set(key, {
        body,
        headers: Object.fromEntries(
          [...headers].filter(([name]) =>
            /^(?:x-cos-meta-|content-type$|cache-control$)/.test(name),
          ),
        ),
        acl: headers.get("x-cos-acl"),
        forbidOverwrite: headers.get("x-cos-forbid-overwrite"),
      });
      return new Response(null);
    }
    if (!object) return new Response(null, { status: 404 });
    return new Response(method === "HEAD" ? null : object.body, { headers: metadata(object) });
  }
  const puts = () =>
    requests.filter((request) => request.method === "PUT").map((request) => request.key);
  return { fetch, store, requests, puts };
}

const manifestObject = (value = published()) => ({
  body: Buffer.from(JSON.stringify(value)),
  headers: { "content-type": "application/json", "cache-control": "no-cache" },
});

function release(t, { android = false, corrupt } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "ait-cos-release-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const names = [...desktop, ...(android ? [apk] : [])];
  for (const name of names) writeFileSync(path.join(directory, name), contents[name]);
  // JSON is YAML, so the builder manifest needs no serializer here.
  const yml = JSON.stringify(updater());
  writeFileSync(path.join(directory, "latest-mac.yml"), yml);
  const sums = [...names.map((name) => [name, contents[name]]), ["latest-mac.yml", yml]]
    .map(([name, value]) => `${hash("sha256", "hex", value)}  ${name}`)
    .join("\n");
  writeFileSync(path.join(directory, "SHA256SUMS"), `${sums}\n`);
  if (corrupt) writeFileSync(path.join(directory, corrupt), "tampered");
  return directory;
}

const run = (directory, cos) =>
  mirrorRelease({
    directory,
    version,
    credentials,
    fetch: cos.fetch,
    sleep: async () => {},
    now: () => 1_800_000_000_000,
    log: () => {},
  });

test("a release is mirrored, verified in public, then published to the beta channel", async (t) => {
  const cos = bucket({ objects: { "latest-macos.json": manifestObject() } });
  const result = await run(release(t, { android: true }), cos);
  // Desktop files first, the pointer once they are all readable, the optional APK last.
  assert.deepEqual(cos.puts(), [
    ...desktop.map((name) => `v0.3.3/${name}`),
    "latest-macos.json",
    `v0.3.3/${apk}`,
  ]);
  for (const name of [...desktop, apk]) {
    const object = cos.store.get(`v0.3.3/${name}`);
    assert.equal(object.body.toString(), contents[name]);
    assert.equal(object.headers["x-cos-meta-sha256"], hash("sha256", "hex", contents[name]));
    assert.equal(object.headers["x-cos-meta-release-version"], version);
    assert.deepEqual([object.acl, object.forbidOverwrite], ["public-read", "true"]);
    const read = cos.requests.filter(
      (request) => request.origin === PUBLIC && request.key === `v0.3.3/${name}`,
    );
    assert.deepEqual(
      read.map((request) => request.method),
      ["HEAD", "GET"],
    );
  }
  const manifest = cos.store.get("latest-macos.json");
  assert.deepEqual([manifest.acl, manifest.forbidOverwrite], ["public-read", null]);
  assert.equal(manifest.headers["x-cos-meta-update-channel"], "beta");
  assert.equal(manifest.headers["x-cos-meta-channel-version"], version);
  assert.equal(manifest.headers["x-cos-meta-release-version"], "0.3.0");
  const value = JSON.parse(manifest.body);
  assert.equal(value.channels.beta.version, version);
  assert.equal(value.channels.beta.path, `files/v0.3.3/${zip}`);
  assert.deepEqual(
    [value.version, value.macos, value.channels.latest],
    ["0.3.0", published().macos, published().channels.latest],
  );
  assert.deepEqual(result.manifest, {
    url: `${PUBLIC}/latest-macos.json`,
    sha256: hash("sha256", "hex", manifest.body),
    size: manifest.body.length,
    beta: version,
    stable: "0.3.0",
  });
  assert.deepEqual(
    result.assets.map((asset) => [asset.name, asset.status, asset.url]),
    [...desktop, apk].map((name) => [name, "uploaded", `${PUBLIC}/v0.3.3/${name}`]),
  );

  // ait-release reruns the same delivery: identical objects are reused, not replaced.
  const before = cos.puts().length;
  const again = await run(release(t, { android: true }), cos);
  assert.deepEqual(cos.puts().slice(before), ["latest-macos.json"]);
  assert(again.assets.every((asset) => asset.status === "already-present"));
  assert.deepEqual(cos.store.get("latest-macos.json").body, manifest.body);
});

test("a release without the Android APK mirrors the desktop files only", async (t) => {
  const cos = bucket({ objects: { "latest-macos.json": manifestObject() } });
  const result = await run(release(t), cos);
  assert.deepEqual(
    result.assets.map((asset) => asset.name),
    desktop,
  );
  assert(!cos.store.has(`v0.3.3/${apk}`));
});

test("a rebuilt file never replaces the published one and the pointer stays put", async (t) => {
  const stale = {
    body: Buffer.from("older build"),
    headers: { "x-cos-meta-sha256": "0".repeat(64) },
  };
  const cos = bucket({
    objects: { "latest-macos.json": manifestObject(), [`v0.3.3/${zip}`]: stale },
  });
  await assert.rejects(
    run(release(t), cos),
    /already holds a different v0\.3\.3\/Ait-0\.3\.3-macos-arm64\.zip/,
  );
  assert.deepEqual(cos.puts(), [`v0.3.3/${dmg}`]);
  assert.equal(cos.store.get(`v0.3.3/${zip}`), stale);
  assert.deepEqual(JSON.parse(cos.store.get("latest-macos.json").body), published());
});

test("nothing is written when the release is inconsistent or the bucket is unsafe", async (t) => {
  const manifest = { "latest-macos.json": manifestObject() };
  const untouched = async (directory, cos, pattern) => {
    await assert.rejects(run(directory, cos), pattern);
    assert.deepEqual(cos.puts(), []);
  };
  await untouched(
    release(t, { corrupt: dmg }),
    bucket({ objects: manifest }),
    /differs from SHA256SUMS/,
  );
  await untouched(
    release(t),
    bucket({ objects: manifest, versioning: "Enabled" }),
    /versioning Enabled/,
  );
  await untouched(
    release(t),
    bucket({ objects: manifest, versioning: "Suspended" }),
    /versioning Suspended/,
  );
  await assert.rejects(
    mirrorRelease({ directory: release(t), version, credentials: {}, fetch: bucket().fetch }),
    /credentials are not configured/,
  );
});

test("a newer beta already on COS keeps the pointer while the files are still mirrored", async (t) => {
  const newer = published();
  newer.channels.beta.version = "0.3.4";
  const cos = bucket({ objects: { "latest-macos.json": manifestObject(newer) } });
  await assert.rejects(run(release(t), cos), /already points at the newer 0\.3\.4/);
  assert.deepEqual(
    cos.puts(),
    desktop.map((name) => `v0.3.3/${name}`),
  );
});

test("transient COS failures are retried and permanent ones name the request", async (t) => {
  const cos = bucket({ objects: { "latest-macos.json": manifestObject() } });
  let failures = 2;
  const flaky = (input, init) => {
    if (init?.method === "PUT" && failures > 0) {
      failures -= 1;
      return failures === 1
        ? Promise.reject(new TypeError("fetch failed", { cause: new Error("socket hang up") }))
        : new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 });
    }
    return cos.fetch(input, init);
  };
  const result = await run(release(t), { fetch: flaky });
  assert.equal(result.assets.length, desktop.length);

  const denied = (input, init) =>
    init?.method === "PUT"
      ? new Response("<Error><Code>AccessDenied</Code></Error>", {
          status: 403,
          headers: { "x-cos-request-id": "request-1" },
        })
      : bucket({ objects: { "latest-macos.json": manifestObject() } }).fetch(input, init);
  await assert.rejects(
    run(release(t), { fetch: denied }),
    (error) =>
      error.message === `COS PUT /v0.3.3/${dmg} returned 403 AccessDenied (request request-1)` &&
      !error.message.includes(credentials.secretKey),
  );
});
