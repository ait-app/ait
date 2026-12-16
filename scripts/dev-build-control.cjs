// Admission and tag handling for the manual .github/workflows/dev-build.yml. Runs are serialized
// by the workflow's concurrency group, and each one publishes main's commit at trigger time, so
// the published dev build only moves forward.

const CI_WORKFLOW = "ci.yml";
const POLL_INTERVAL_MS = 30_000;
// One hour of polling; the prepare job's timeout leaves room for the API calls around it.
const POLL_ATTEMPTS = 120;

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// The ADR workflow pushes main's regenerated decision index with the workflow token, and such a
// push starts no CI run. The index is generated from the ADRs its parent already carries, so that
// parent's CI stands for it.
const ADR_INDEX = "docs/decisions/README.md";
const ADR_INDEX_AUTHOR = "github-actions[bot]";
// Bounds the walk past consecutive index commits.
const ADR_INDEX_HOPS = 5;

// The parent of `sha` when `sha` only regenerates the ADR index, otherwise null.
async function adrIndexParent({ github, context, sha }) {
  const { data } = await github.rest.repos.getCommit({ ...context.repo, ref: sha });
  const generated =
    data.author?.login === ADR_INDEX_AUTHOR &&
    data.parents?.length === 1 &&
    data.files?.length === 1 &&
    data.files[0].filename === ADR_INDEX;
  return generated ? data.parents[0].sha : null;
}

// The latest CI result for a commit's push to main: a conclusion, "pending", or null when no run
// is listed yet.
async function ciRun({ github, context, sha }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: CI_WORKFLOW,
    head_sha: sha,
    event: "push",
    per_page: 20,
  });
  const [run] = data.workflow_runs
    .filter((candidate) => candidate.head_branch === "main")
    .sort((a, b) => b.run_number - a.run_number);
  if (!run) return null;
  return run.status === "completed" ? run.conclusion : "pending";
}

// The latest CI result for this commit's push to main, or for the commit that ADR index commits
// were made on: the commit CI ran on, and a conclusion or "pending".
async function ciResult({ github, context }) {
  let sha = context.sha;
  for (let hop = 0; ; hop += 1) {
    const result = await ciRun({ github, context, sha });
    if (result !== null) return { sha, result };
    // A push's CI run can appear a moment after the push itself.
    const parent = hop < ADR_INDEX_HOPS ? await adrIndexParent({ github, context, sha }) : null;
    if (parent === null) return { sha, result: "pending" };
    sha = parent;
  }
}

// Whether this run should build and publish `context.sha`: CI must have passed on the same
// commit, or on the commit that ADR index commits were made on. A CI run that is still in
// progress is awaited.
async function admit({ github, context, core, wait = sleep, attempts = POLL_ATTEMPTS }) {
  let noticed = false;
  for (let attempt = 1; ; attempt += 1) {
    const { sha, result } = await ciResult({ github, context });
    if (sha !== context.sha && !noticed) {
      core.notice(`${context.sha} only regenerates the ADR index; CI on ${sha} decides.`);
      noticed = true;
    }
    if (result === "success") return true;
    if (result !== "pending" || attempt >= attempts) {
      core.warning(`CI on ${sha} is ${result}; the previous dev build stays published.`);
      return false;
    }
    await wait(POLL_INTERVAL_MS);
  }
}

// A repository or organization rule refused to change a protected ref.
function protectedRef(error) {
  return error.status === 422 && /rule violation|protected ref/i.test(error.message ?? "");
}

// Point the `dev` tag at this build before the published release is touched, so a refused
// ref update can never leave the channel without a release. When a rule protects the tag, it
// stays where it is and the release still publishes this build; the notes and BUILD-INFO.json
// record the actual source commit.
async function moveTag({ github, context, core }) {
  const ref = { ...context.repo, ref: "tags/dev" };
  let current;
  try {
    ({ data: current } = await github.rest.git.getRef(ref));
  } catch (error) {
    if (error.status !== 404) throw error;
    await github.rest.git.createRef({
      ...context.repo,
      ref: "refs/tags/dev",
      sha: context.sha,
    });
    return;
  }
  if (current.object?.sha === context.sha) return;
  try {
    await github.rest.git.updateRef({ ...ref, sha: context.sha, force: true });
  } catch (error) {
    if (!protectedRef(error)) throw error;
    core.warning(
      `A ruleset protects the dev tag, so it stays at ${current.object?.sha}. ` +
        `The release still publishes ${context.sha}. Allow GitHub Actions to bypass the rule ` +
        "to keep the tag on the published build.",
    );
  }
}

module.exports = { admit, moveTag };
