/**
 * The two service-owned pages the onboarding journey visits. The real pages belong to the online
 * service's website, not to this repository, so their markup and their `/__test-center/*`
 * backend are invented. What is taken from this repository is their contract with the client:
 *
 * - `/login?client=1` is where the client sends a signed-out browser (`BrowserAccountGate`,
 *   `loginWithBrowser` in browser-account.web.ts). A successful sign-in stores the session as
 *   `ait.access-token` in this origin's localStorage and returns to `/` with a full page load
 *   (ADR-132, ADR-188).
 * - `/auth/device` is the approval page `aitd login` names (`VERIFICATION_URI` in
 *   crates/host-link/src/lib.rs). It approves a user code with the signed-in account through
 *   `POST /api/v1/auth/device/approve`, the request `authorizeHost()` in
 *   packages/client/src/account-session.ts makes.
 */

const STYLE = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
  /* Not for [hidden]: an author display rule would override the attribute. */
  form:not([hidden]), section:not([hidden]) { display: grid; gap: 0.5rem; margin: 1.5rem 0; }
  input, button { font: inherit; padding: 0.5rem; }
  [role="alert"] { color: #b00020; }
  .fixture { color: #666; font-size: 0.85rem; }
`;

function renderPage(title: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <style>${STYLE}</style>
  </head>
  <body>
    <p class="fixture">Ait E2E test center. This page stands in for the online service.</p>
    ${body}
    <script>
      const TOKEN_KEY = "ait.access-token";
      async function post(path, body, token) {
        const response = await fetch(path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: "Bearer " + token } : {}),
          },
          body: JSON.stringify(body),
        });
        const value = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(value.error?.message ?? "The request failed.");
        return value;
      }
      function fields(form) {
        return Object.fromEntries(new FormData(form));
      }
      ${script}
    </script>
  </body>
</html>`;
}

export const LOGIN_PAGE = renderPage(
  "Sign in to Ait",
  `
    <h1>Sign in to Ait</h1>
    <p role="alert" data-testid="login-error" hidden></p>
    <p role="status" data-testid="login-notice" hidden></p>
    <form data-testid="signin-form">
      <h2>Sign in</h2>
      <input name="email" type="email" aria-label="Email" placeholder="Email" required />
      <input name="password" type="password" aria-label="Password" placeholder="Password" required />
      <button type="submit" data-testid="signin-submit">Sign in</button>
    </form>
    <form data-testid="signup-form">
      <h2>Create an account</h2>
      <input name="display_name" aria-label="Name" placeholder="Name" required />
      <input name="email" type="email" aria-label="New account email" placeholder="Email" required />
      <input
        name="password"
        type="password"
        aria-label="New account password"
        placeholder="Password"
        required
      />
      <button type="submit" data-testid="signup-submit">Create account</button>
    </form>
  `,
  `
    const error = document.querySelector('[data-testid="login-error"]');
    const notice = document.querySelector('[data-testid="login-notice"]');
    function show(element, text) {
      error.hidden = notice.hidden = true;
      element.textContent = text;
      element.hidden = false;
    }
    document.querySelector('[data-testid="signup-form"]').addEventListener("submit", (event) => {
      event.preventDefault();
      post("/__test-center/signup", fields(event.target)).then(
        (account) => {
          event.target.reset();
          show(notice, "Account created for " + account.email + ". Sign in to continue.");
        },
        (failure) => show(error, failure.message),
      );
    });
    document.querySelector('[data-testid="signin-form"]').addEventListener("submit", (event) => {
      event.preventDefault();
      post("/__test-center/signin", fields(event.target)).then(
        (session) => {
          localStorage.setItem(TOKEN_KEY, session.access_token);
          // The client owns the site root; other sign-ins continue where they came from.
          const next = new URLSearchParams(location.search).get("next");
          location.assign(next && next.startsWith("/") ? next : "/");
        },
        (failure) => show(error, failure.message),
      );
    });
  `,
);

export const DEVICE_PAGE = renderPage(
  "Authorize a machine",
  `
    <h1>Authorize a machine</h1>
    <p role="alert" data-testid="device-error" hidden></p>
    <form data-testid="device-code-form">
      <input name="user_code" aria-label="Code" placeholder="XXXX-XXXX-XXXX" required />
      <button type="submit" data-testid="device-continue">Continue</button>
    </form>
    <section data-testid="device-machine" hidden>
      <p>
        <strong data-testid="device-machine-name"></strong>
        (<span data-testid="device-machine-platform"></span>) asks to join your account as a new
        Host.
      </p>
      <button type="button" data-testid="device-approve">Authorize</button>
    </section>
    <p role="status" data-testid="device-result" hidden></p>
  `,
  `
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) location.replace("/login?next=" + encodeURIComponent(location.pathname));
    const error = document.querySelector('[data-testid="device-error"]');
    const machine = document.querySelector('[data-testid="device-machine"]');
    const result = document.querySelector('[data-testid="device-result"]');
    const form = document.querySelector('[data-testid="device-code-form"]');
    function fail(failure) {
      error.textContent = failure.message;
      error.hidden = false;
    }
    let userCode = "";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      error.hidden = machine.hidden = true;
      userCode = fields(form).user_code.trim();
      post("/__test-center/device", { user_code: userCode }, token).then((found) => {
        document.querySelector('[data-testid="device-machine-name"]').textContent = found.name;
        document.querySelector('[data-testid="device-machine-platform"]').textContent =
          found.platform;
        machine.hidden = false;
      }, fail);
    });
    document.querySelector('[data-testid="device-approve"]').addEventListener("click", () => {
      post("/api/v1/auth/device/approve", { user_code: userCode }, token).then(() => {
        form.hidden = machine.hidden = true;
        result.textContent = "Authorized. Return to the terminal running aitd login.";
        result.hidden = false;
      }, fail);
    });
  `,
);
