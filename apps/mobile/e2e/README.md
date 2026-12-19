# App E2E against Ait

Run from the repository root after `npm install` and installing Playwright Chromium.
Rust/Cargo and Python 3 are required. Global setup builds the frontend dependencies and
`daemon`, warms Metro, then starts one isolated Ait server per Playwright worker.

```sh
npm run test:e2e --workspace=@ait/mobile -- e2e/browser/ait-daemon.spec.ts e2e/browser/workspace-model-restart.spec.ts e2e/browser/daemon-lifecycle.spec.ts
```

CI runs the composer prompt/reply path and Provider model-preset journeys in the `web-client-e2e`
job. The preset checks use the offline OMP peer: settings create a native preset, desktop and mobile
model cards apply it, and a draft's first message preserves its saved role assignments.

```sh
npm run test:e2e:smoke --workspace=@ait/mobile
```

`E2E_AITD_BIN=/absolute/path/to/server` skips the Cargo build. The binary must
implement Ait's v1 API. No installed or published Paseo server is used.

- Workers allocate their own data directory, port, token and provider fixture.
  Server output is retained in that directory as `server.log` until teardown.
- Node helpers use Bearer authentication and the production Rust adapter at `/v1/ws`.
- The browser uses `/v1/auth/ws-ticket` and the production browser transport.
- Test host records use the server's real UUID and the token for that particular port.
- Secondary servers register in a worker-owned connection registry. Seed clients reject
  unknown ports, including local developer services on 6767, 6768 and 7316.
- Ordinary tests use the offline Codex stdio peer from the Rust Provider tests, copied
  into a temporary executable. They do not invoke an installed authenticated model CLI.
  With `AIT_E2E_STREAM_MODELS=1`, which the worker sets, the peer also offers timed stream
  models (`ten-second-stream`, `one-minute-stream`, ...) and prompt directives (`emit N agent
stream updates`, `... until interrupted`) that stand in for Paseo's synthetic `mock` provider,
  which the Rust daemon never had. Specs written for that provider now create `codex` agents.
- `.github/workflows/e2e-nightly.yml` runs the whole `browser` project nightly in six shards.
  `e2e/known-failures.json` lists the tests that may still fail; any other failure fails the run
  (`e2e/support/known-failures-reporter.ts`). A listed test that passes is only reported, since
  some listed tests are flaky; remove a test from the list in the change that fixes it. `E2E_UPDATE_KNOWN_FAILURES=1` rewrites the list from
  a run.
- `test:e2e:real` explicitly opts into installed providers. `AIT_SERVER_CODEX_BIN` and
  `AIT_SERVER_CLAUDE_BIN` select their executable paths in that mode.
- `E2E_AIT_DATA_ROOT` places worker directories beneath a selected root;
  `E2E_KEEP_AIT_DATA=1` preserves generated state for debugging.
- Playwright traces and recordings may include temporary credentials and remain ignored.

## New-user onboarding journey

```sh
npm run test:e2e:onboarding --workspace=@ait/mobile
```

`e2e/onboarding/onboarding-new-user.spec.ts` walks one browser, starting without storage, through
a new user's first session: sign-up and sign-in, `aitd login` approved by that account, `aitd run`,
the first project, workspace and prompt, a reload, a daemon stop and restart, and sign-out. It has
its own config (`playwright.onboarding.config.ts`) because it needs Metro in console mode
(`EXPO_PUBLIC_AIT_CONSOLE=1`) and must start without the seeded direct host of the `browser`
project. `E2E_AITD_BIN` skips the Cargo build here too.

- Real: the web client bundle in console mode, driven only through its UI, and the `aitd` binary,
  run as [the headless daemon guide](../../../docs/operations/headless-daemon.md) describes. The
  daemon obtains and stores its own credentials; the spec passes it `AIT_CENTER_URL`, a data
  directory and a listen address. Its provider is the offline Codex stdio peer.
- Stand-in: the online service, which is not in this repository. `e2e/onboarding/support/test-center.ts`
  serves the client and the service on one loopback origin, as the service gateway does. It
  provides `/login` and `/auth/device` (markup invented, in `pages.ts`), the `/api/v1/*` endpoints
  the client and the daemon call, and an `ait-hub-v1` relay between the browser's access link and
  the daemon's serve link. Each behavior cites the client or daemon code it follows.
- `aitd login` prints the official approval URL whatever `AIT_CENTER_URL` is, so the spec opens the
  same path on the stand-in.
- The client comes from the development Metro behind a reverse proxy, like the other specs, not
  from `npm run build:web-console`: an export inlines `EXPO_PUBLIC_*` when it transforms. The development
  server injects `EXPO_PUBLIC_*` when it serves a bundle, so a transform cached by an ordinary
  Metro cannot leak the other value.
- `E2E_ONBOARDING_METRO_PORT` reuses a console-mode Metro you started yourself.

The stand-in is deliberately smaller than a real service:

- State lives in memory. Tokens are unsigned and never expire early; node-session leases never
  expire, and a second process registering the same Host is not refused as a conflict.
- Hub links cannot be resumed: the welcome announces a zero grace period, nothing is kept for
  replay, and a resume attempt gets `error{resume_expired}`. Frames are acknowledged one by one.
- `hosts` is always a full snapshot with `online` or `offline`, never a delta or `reconnecting`.
- Session windows and `credit` pass through between the two peers; the stand-in enforces neither
  them nor the per-link session limit.
- The only center method is `share.subscribe`, answered with no groups and no shares. Push
  registration, account events, the agent directory, guest, peer, automation and cross-DP
  (`redirect`) sessions are absent.
- `bulk` is advertised because both peers require it, but bulk tickets are refused, so a download
  would run on the main link.

Relay, plugin and historical Paseo server compatibility tests have been removed. All
remaining server launchers target Ait. The broad inherited `browser` project also contains
UI behavior tests that still assume Paseo's mock provider, directory subscriptions,
creation receipts, or old wire-frame shapes; those assumptions need individual migration.
The focused command above is the Ait harness regression, not a claim that every inherited
UI scenario is supported by the server.

Migration details and focused results: [validation report](../../../docs/archive/reports/clients/ait-e2e-migration.md).
