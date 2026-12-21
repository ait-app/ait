# Repository guidance

Before changing a file, run `node scripts/adr.mjs governs <path>` to list the ADRs in force for it.
Before changing domain boundaries, read [the documentation guide](docs/README.md).

- Rust is the fixed implementation language; keep the root Cargo workspace buildable.
- Before any Rust change, read and follow [the Rust style guide](docs/policy/rust.md). All Rust changes, including tests and refactors, MUST comply with it.
- Dependencies point inward: adapters implement ports; application coordinates domain behavior.
- Never commit credentials, provider tokens, local SQLite databases, or runtime artifacts.
- Run format and lint checks appropriate to the changed files before handing off changes. `npm run verify` maps changed files to the format, lint, affected-test and docs checks; CI runs the same script.
- Run only tests for the changed code and directly related behavior, including when preparing commits or updating PRs. Run full Rust workspace tests only when explicitly requested by the user; workspace-wide coverage counts as a full test run and requires the same explicit request. A request to commit changes or update a PR does not imply a request for full tests or coverage.
- Keep provider behavior tests in the crate that owns the behavior: an adapter's tests in its `crates/provider/<adapter>`, runtime tests in `crates/provider/runtime`, tests that need several real adapters in `crates/provider/builtin`. This holds for every adapter, including Oh My Pi in `crates/provider/omp` (ADR-249); see [ADR-270](docs/decisions/providers/adr-270-provider-crate-family.md). A provider crate's package name is its path under `crates/` joined with dashes (`crates/provider/codex` is `provider-codex`); the one exception is the runtime, which keeps the package name `provider` in `crates/provider/runtime` ([ADR-273](docs/decisions/providers/adr-273-provider-crate-directory.md)). Keep them next to the owning code. Daemon tests cover host lifecycle, transport, and cross-capability integration; see [ADR-179](docs/decisions/providers/adr-179-provider-owned-tests.md).
- If the current task changes no Rust code in `bins/` or `crates/`, skip Rust tests unless the user explicitly requests them.
- Tests wait for the event, message or process exit they depend on, not for wall-clock time. `npm run check:conventions` holds each test file to its count of `sleep`, timer-promise and `waitForTimeout` waits in `scripts/real-time-waits.json`: do not add any, run `node scripts/check-conventions.mjs --update` after removing some, and end a line that waits on a paused Tokio clock or fake timers with `// virtual time`.

## Documentation for every change

Review the full diff against the [documentation policy](docs/policy/documentation.md) before
handoff and whenever you open or update a PR. Assess each item independently and include all
applicable updates in the same PR.

- **Update current documentation** when behavior, defaults, constraints or workflows change. Replace outdated claims in the affected sections of `docs/architecture/` and `docs/operations/`. Keep `docs/README.md` for navigation only.
- **Write an ADR** for durable changes to ownership, dependencies, cross-component contracts, security boundaries or shared lifecycle rules. Update [the architecture overview](docs/architecture/README.md) and the affected spec. For follow-up work covered by an existing decision, cite that ADR and update its revision note if needed.
- **Update [CHANGELOG.md](CHANGELOG.md)** for user-visible features, behavior changes and fixes. Add an entry under `## Unreleased`, creating the section above the latest release if absent. Describe what users will notice and any action they need to take.

For a new ADR, open a draft PR first. Use its number for the file (PR 950 adds `adr-950-<slug>.md`).
Add at most one ADR per PR. Leave `docs/decisions/README.md` to the index workflow on `main` after merge.

## PR and issue templates

Use the repository templates even when supplying a body through the CLI or API. Write in the
language of the discussion.

- **Pull requests** follow the [PR template](.github/pull_request_template.md). In Documentation, link each update or explain separately why current documentation, ADRs or the changelog need no change. Report verification results and coverage separately.
- **Issues** use the [bug report](.github/ISSUE_TEMPLATE/bug_report.yml), [feature request](.github/ISSUE_TEMPLATE/feature_request.yml) or [engineering task](.github/ISSUE_TEMPLATE/engineering_task.yml) form. Name the affected area and the symptom or requested outcome in the title.
