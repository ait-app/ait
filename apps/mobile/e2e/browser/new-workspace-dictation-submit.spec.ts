import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import {
  openNewWorkspaceComposer,
  selectWorkspaceIsolation,
} from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

type WebSocketMessage = string | Buffer;

const TRANSCRIPT = "Keep this spoken prompt visible while creating the workspace";
const CREATE_FAILURE = "Synthetic workspace creation failure";

function readEnvelope(message: WebSocketMessage): {
  type: string;
  method?: string;
  params?: Record<string, unknown>;
  request_id?: string;
} | null {
  if (typeof message !== "string" || !message.startsWith("{")) return null;
  return JSON.parse(message);
}

async function installSyntheticMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const mediaDevices = navigator.mediaDevices;
    Object.defineProperty(mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const context = new AudioContext();
        const oscillator = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        return destination.stream;
      },
    });
  });
}

async function installDictationFailureHarness(page: Page) {
  let resolveAudioChunk!: () => void;
  let resolveCreateRequest!: () => void;
  const audioChunk = new Promise<void>((resolve) => {
    resolveAudioChunk = resolve;
  });
  const createRequest = new Promise<void>((resolve) => {
    resolveCreateRequest = resolve;
  });
  let failCreate: (() => void) | null = null;

  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();

    // Preserve the host's actual v1 hello and advertised methods. Only the
    // dictation stream and the pending workspace creation are synthetic.
    function emit(method: string, params: Record<string, unknown>) {
      ws.send(JSON.stringify({ type: "event", method, params }));
    }

    ws.onMessage((message) => {
      const request = readEnvelope(message);
      const dictationId = request?.params?.dictationId;
      if (request?.type === "event" && typeof dictationId === "string") {
        switch (request.method) {
          case "dictation.stream.start":
            emit("dictation.stream.ack", { dictationId, ackSeq: -1 });
            return;
          case "dictation.stream.chunk":
            emit("dictation.stream.ack", { dictationId, ackSeq: request.params?.seq });
            resolveAudioChunk();
            return;
          case "dictation.stream.finish":
            emit("dictation.stream.finish.accepted", { dictationId, timeoutMs: 5000 });
            emit("dictation.stream.final", { dictationId, text: TRANSCRIPT });
            return;
          case "dictation.stream.cancel":
            return;
        }
      }
      if (request?.type === "request" && request.method === "workspace.create.request") {
        failCreate = () => {
          ws.send(
            JSON.stringify({
              type: "response",
              request_id: request.request_id,
              result: { workspace: null, setupTerminalId: null, error: CREATE_FAILURE },
            }),
          );
        };
        resolveCreateRequest();
        return;
      }

      server.send(message);
    });
  });

  return {
    waitForAudio: () => audioChunk,
    waitForCreateRequest: () => createRequest,
    failWorkspaceCreation: () => {
      if (!failCreate) {
        throw new Error("Workspace creation request has not been received");
      }
      failCreate();
    },
  };
}

async function dictateAndSend(page: Page, waitForAudio: () => Promise<void>): Promise<void> {
  await page.getByRole("button", { name: "Start dictation" }).click();
  await waitForAudio();
  await page.getByRole("button", { name: "Insert transcription and send" }).click();
}

test.describe("New Workspace dictation submit", () => {
  test.describe.configure({ timeout: 240_000 });

  test("keeps the spoken prompt visible while pending and after failure", async ({ page }) => {
    const seeded = await seedWorkspace({ repoPrefix: "dictation-submit-" });
    await installSyntheticMicrophone(page);
    const harness = await installDictationFailureHarness(page);

    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await openNewWorkspaceComposer(page, {
        projectKey: seeded.projectKey,
        projectDisplayName: seeded.projectDisplayName,
      });
      await selectWorkspaceIsolation(page, "local");

      await dictateAndSend(page, harness.waitForAudio);
      await harness.waitForCreateRequest();

      const composer = page.getByRole("textbox", { name: "Message agent..." });
      await expect(composer).toHaveValue(TRANSCRIPT);
      await expect(composer).not.toBeEditable();

      harness.failWorkspaceCreation();

      await expect(composer).toBeEditable();
      await expect(composer).toHaveValue(TRANSCRIPT);
      await expect(page.getByText(CREATE_FAILURE).first()).toBeVisible();
    } finally {
      await seeded.cleanup();
    }
  });
});
