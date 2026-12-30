import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chooseSeed, seedWorktreeTarget, workspaceCrates } from "./seed-worktree-target.mjs";

const rust = "rustc 1.98.1 (48a229cea 2026-09-01)";
const candidate = (root, freshness, overrides = {}) => ({
  root,
  freshness,
  device: 1,
  rustInfo: rust,
  ...overrides,
});
const wanted = { device: 1, rustVersion: "1.98.1" };

test("chooses the most recently built checkout", () => {
  assert.equal(chooseSeed([candidate("old", 1), candidate("new", 2)], wanted).root, "new");
});

test("rejects other toolchains, since cargo would rebuild everything anyway", () => {
  const stale = candidate("stale", 9, { rustInfo: "rustc 1.90.0 (aaaaaaaaa 2026-01-01)" });
  assert.equal(chooseSeed([stale, candidate("match", 1)], wanted).root, "match");
});

test("rejects other volumes, where a clone would be a full copy", () => {
  assert.equal(chooseSeed([candidate("usb", 9, { device: 2 })], wanted), null);
});

function repository(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "ait-seed-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, "main");
  mkdirSync(main);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: main, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "--quiet");
  writeFileSync(path.join(main, "rust-toolchain.toml"), 'channel = "1.98.1"\n');
  writeFileSync(path.join(main, ".gitignore"), "target/\n.tmp/\n");
  git("add", ".");
  git(
    "-c",
    "user.name=CI",
    "-c",
    "user.email=ci@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "init",
  );
  const worktree = path.join(root, "feature");
  git("worktree", "add", "--quiet", "-b", "feature", worktree);
  return { main, worktree };
}

function build(root, artifact = "artifact") {
  mkdirSync(path.join(root, "target/debug/.fingerprint"), { recursive: true });
  writeFileSync(path.join(root, "target/debug/deps.rlib"), artifact);
  for (const unit of [
    "domain-0123456789abcdef",
    "provider-core-0123456789abcdef",
    "provider_core-abcdef0123456789",
    "domain-extra-0123456789abcdef",
  ]) {
    mkdirSync(path.join(root, "target/debug/.fingerprint", unit));
  }
  writeFileSync(path.join(root, "target/.rustc_info.json"), rust);
  mkdirSync(path.join(root, "target/release"));
}

test("leaves an existing target directory alone", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  mkdirSync(path.join(worktree, "target"));
  assert.match(seedWorktreeTarget(worktree), /already exists/);
  assert.equal(existsSync(path.join(worktree, "target/debug")), false);
});

test("preserves a LayerFS-inherited warm target directory untouched", (t) => {
  const { main, worktree } = repository(t);
  build(main, "main-checkout-artifact");
  build(worktree, "layerfs-warm-base-artifact");
  let cloned = false;
  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: () => {
      cloned = true;
      return true;
    },
  });
  assert.match(result, /already exists/);
  assert.equal(cloned, false);
  assert.equal(
    readFileSync(path.join(worktree, "target/debug/deps.rlib"), "utf8"),
    "layerfs-warm-base-artifact",
  );
  assert.equal(
    existsSync(path.join(worktree, "target/debug/.fingerprint/domain-0123456789abcdef")),
    true,
  );
});

test("skips safely across devices such as a first LayerFS mount without copying", (t) => {
  const { main, worktree } = repository(t);
  build(main, "main-checkout-artifact");
  let probeCalled = false;
  let cloneCalled = false;
  const result = seedWorktreeTarget(worktree, {
    statSync: (targetPath) => {
      const info = statSync(targetPath);
      // Simulate the new worktree living on a LayerFS FUSE/NFS mount distinct from main.
      const dev = path.resolve(targetPath) === path.resolve(worktree) ? info.dev + 999 : info.dev;
      return { dev, mtimeMs: info.mtimeMs };
    },
    copyWithCloneProbe: () => {
      probeCalled = true;
      return true;
    },
    cloneEntry: () => {
      cloneCalled = true;
      return { status: 0, stderr: "" };
    },
  });
  assert.match(result, /on this volume; skipping the seed/);
  assert.equal(probeCalled, false);
  assert.equal(cloneCalled, false);
  assert.equal(existsSync(path.join(worktree, "target")), false);
});

test("skips cleanly and removes staging when copy-on-write cloning is unsupported", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: () => false,
  });
  assert.match(result, /cannot clone files; skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "target")), false);
  assert.deepEqual(
    spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout,
    "",
  );
});

test("ignores unmounted or missing sibling worktrees and avoids self-seeding through symlinks", (t) => {
  const { main, worktree } = repository(t);
  const stale = path.join(path.dirname(worktree), "unmounted-layerfs");
  const add = spawnSync("git", ["worktree", "add", "--quiet", "-b", "unmounted", stale], {
    cwd: main,
    encoding: "utf8",
  });
  assert.equal(add.status, 0, add.stderr);
  rmSync(stale, { recursive: true, force: true });

  const link = path.join(path.dirname(worktree), "feature-link");
  symlinkSync(worktree, link);
  assert.match(seedWorktreeTarget(link), /skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "target")), false);
});

test("clones dev artifacts and drops both hyphenated and underscored workspace fingerprints", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  mkdirSync(path.join(worktree, "crates/domain"), { recursive: true });
  writeFileSync(path.join(worktree, "crates/domain/Cargo.toml"), 'name = "domain"\n');
  mkdirSync(path.join(worktree, "crates/provider/core"), { recursive: true });
  writeFileSync(path.join(worktree, "crates/provider/core/Cargo.toml"), 'name = "provider-core"\n');

  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: (source, destination) => {
      cpSync(source, destination);
      return true;
    },
    cloneEntry: (source, destination) => {
      cpSync(source, destination, { recursive: true });
      return { status: 0, stderr: "" };
    },
  });
  assert.match(result, /Seeded target\//);
  assert.equal(readFileSync(path.join(worktree, "target/debug/deps.rlib"), "utf8"), "artifact");
  assert.equal(existsSync(path.join(worktree, "target/release")), false);
  assert.equal(readFileSync(path.join(worktree, "target/.rustc_info.json"), "utf8"), rust);
  const fingerprints = path.join(worktree, "target/debug/.fingerprint");
  assert.equal(existsSync(path.join(fingerprints, "domain-0123456789abcdef")), false);
  assert.equal(existsSync(path.join(fingerprints, "provider-core-0123456789abcdef")), false);
  assert.equal(existsSync(path.join(fingerprints, "provider_core-abcdef0123456789")), false);
  assert.equal(existsSync(path.join(fingerprints, "domain-extra-0123456789abcdef")), true);
  assert.deepEqual(
    spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout,
    "",
  );
});

test("skips quietly when no checkout has been built", (t) => {
  const { worktree } = repository(t);
  assert.match(seedWorktreeTarget(worktree), /skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "target")), false);
});

test(
  "clones the dev profile only and leaves no staging directory",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { main, worktree } = repository(t);
    build(main);
    assert.match(seedWorktreeTarget(worktree), /Seeded target\//);
    assert.equal(readFileSync(path.join(worktree, "target/debug/deps.rlib"), "utf8"), "artifact");
    assert.equal(existsSync(path.join(worktree, "target/release")), false);
    assert.equal(readFileSync(path.join(worktree, "target/.rustc_info.json"), "utf8"), rust);
    assert.deepEqual(
      spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout,
      "",
    );
  },
);

test(
  "drops workspace fingerprints so another branch's output can never look fresh",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { main, worktree } = repository(t);
    build(main);
    mkdirSync(path.join(worktree, "crates/domain"), { recursive: true });
    writeFileSync(path.join(worktree, "crates/domain/Cargo.toml"), 'name = "domain"\n');
    // `crates/provider` is a directory of crates, so its members are found one level down.
    mkdirSync(path.join(worktree, "crates/provider/core"), { recursive: true });
    writeFileSync(
      path.join(worktree, "crates/provider/core/Cargo.toml"),
      'name = "provider-core"\n',
    );
    assert.deepEqual(workspaceCrates(worktree).toSorted(), ["domain", "provider-core"]);
    assert.match(seedWorktreeTarget(worktree), /Seeded target\//);
    const fingerprints = path.join(worktree, "target/debug/.fingerprint");
    assert.equal(existsSync(path.join(fingerprints, "domain-0123456789abcdef")), false);
    // A registry crate whose name merely starts with a workspace crate's name stays reusable.
    assert.equal(existsSync(path.join(fingerprints, "domain-extra-0123456789abcdef")), true);
  },
);
