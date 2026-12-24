import { expect, test as base } from "../support/fixtures";
import {
  appendSettledTimelineTurns,
  createNearTenMegabyteAssistantPng,
  createSettledMockAgent,
  createSmallAssistantPng,
  emitSettledAssistantImage,
  expectAssistantImageNotMounted,
  expectAssistantImageRendered,
  openAssistantImageTimeline,
  openExistingImageAgentTabs,
  remountAndRecoverAssistantImageFromHistory,
  sendFollowUpAndExpectVisibleResponse,
  switchAwayAndBackWithoutImageInstability,
  userPagesUntilAssistantImageRenders,
} from "../support/helpers/assistant-images";
import { expectAgentReadyToInterrupt } from "../support/helpers/agent-stream";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";

const test = base.extend<{ imageWorkspace: SeededWorkspace }>({
  imageWorkspace: async ({ page: _page }, provide) => {
    const workspace = await seedWorkspace({ repoPrefix: "agent-tab-image-stability-" });
    try {
      await provide(workspace);
    } finally {
      await workspace.cleanup();
    }
  },
});

test("switching between settled agent tabs keeps a real assistant PNG rendered", async ({
  imageWorkspace: workspace,
  page,
}) => {
  test.setTimeout(120_000);
  const image = await createSmallAssistantPng(workspace, {
    alt: "Real file image",
    fileName: "assistant-preview.png",
  });
  const imageAgent = await createSettledMockAgent(workspace, "Image timeline");
  const otherAgent = await createSettledMockAgent(workspace, "Other timeline");
  await emitSettledAssistantImage(workspace.client, imageAgent, image);

  await openExistingImageAgentTabs(page, { imageAgent, otherAgent });
  await expectAssistantImageRendered(page, image);
  await switchAwayAndBackWithoutImageInstability(page, { image, imageAgent, otherAgent });
});

test("opens a timeline image in a zoomable lightbox", async ({
  imageWorkspace: workspace,
  page,
}) => {
  test.setTimeout(120_000);
  const image = await createSmallAssistantPng(workspace, {
    alt: "Zoomable timeline image",
    fileName: "zoomable-timeline-image.png",
  });
  const imageAgent = await createSettledMockAgent(workspace, "Zoomable image timeline");
  await emitSettledAssistantImage(workspace.client, imageAgent, image);
  await openAssistantImageTimeline(page, imageAgent);
  await expectAssistantImageRendered(page, image);

  await page.getByTestId("assistant-message").getByAltText(image.alt, { exact: true }).click();
  const lightboxImage = page.getByTestId("attachment-lightbox-image");
  const canvas = page.getByTestId("attachment-lightbox-canvas");
  await expect(lightboxImage).toBeVisible();
  const transformedContent = canvas.locator(":scope > div").first();
  const initialBox = await transformedContent.boundingBox();
  const canvasBox = await canvas.boundingBox();
  expect(initialBox).not.toBeNull();
  expect(canvasBox).not.toBeNull();
  expect(initialBox!.width).toBeLessThan(canvasBox!.width);
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  // The lightbox can open under the pointer without a mouseenter. Focus exposes
  // the toolbar independently of the pointer's position on the previous screen.
  await zoomIn.focus();
  await expect(zoomIn).toHaveCSS("pointer-events", "auto");
  await zoomIn.click();
  await zoomIn.click();
  await zoomIn.click();
  await zoomIn.click();
  await expect
    .poll(async () => (await transformedContent.boundingBox())?.width ?? 0)
    .toBeGreaterThan(canvasBox!.width);

  await canvas.dblclick({ position: { x: canvasBox!.width / 2, y: canvasBox!.height / 2 } });
  await expect
    .poll(async () => Math.round((await transformedContent.boundingBox())?.width ?? 0))
    .toBe(Math.round(initialBox!.width));

  await workspace.client.sendAgentMessage(
    imageAgent.id,
    "Stay running while the assistant image lightbox is closed.",
  );
  await expectAgentReadyToInterrupt(page);

  await page.keyboard.press("Escape");
  await expect(lightboxImage).toHaveCount(0);
  await expectAgentReadyToInterrupt(page);
});

test("reloading a timeline anchors near-tail assistant image growth", async ({
  imageWorkspace: workspace,
  page,
}) => {
  test.setTimeout(120_000);
  const image = await createSmallAssistantPng(workspace, {
    alt: "Reload geometry image",
    fileName: "reload-geometry-image.png",
  });
  const imageAgent = await createSettledMockAgent(workspace, "Reload image geometry");
  await emitSettledAssistantImage(workspace.client, imageAgent, image);
  await appendSettledTimelineTurns(workspace.client, imageAgent, 3);

  await openAssistantImageTimeline(page, imageAgent);
  await expectAssistantImageRendered(page, image);
  await page.reload({ waitUntil: "commit" });

  // Markdown now reserves the same height before and after decode. Reproduce a
  // shorter placeholder during reload, then let the real image expand in place.
  const placeholder = await page.addStyleTag({
    content: `[data-testid="assistant-message"] img[alt=${JSON.stringify(image.alt)}] { height: 96px !important; }`,
  });
  await expectAssistantImageRendered(page, image);
  const rendered = page.getByTestId("assistant-message").getByAltText(image.alt, { exact: true });
  const geometry = () =>
    rendered.evaluate((element) => {
      const scroll = element.closest('[data-testid="agent-chat-scroll"]');
      if (!(scroll instanceof HTMLElement)) throw new Error("Image is not in the timeline");
      return {
        height: element.getBoundingClientRect().height,
        scrollTop: scroll.scrollTop,
        tail: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
      };
    });
  await expect.poll(async () => (await geometry()).tail).toBeLessThanOrEqual(1);
  const initial = await geometry();
  expect(initial.height).toBe(96);
  await placeholder.evaluate((style) => {
    style.parentNode?.removeChild(style);
  });
  await expect.poll(async () => (await geometry()).height).toBeGreaterThan(initial.height);
  await expect.poll(async () => (await geometry()).scrollTop).toBeGreaterThan(initial.scrollTop);
  await expect.poll(async () => (await geometry()).tail).toBeLessThanOrEqual(1);
});

test("a real assistant PNG remains reachable through pagination and remount", async ({
  imageWorkspace: workspace,
  page,
}) => {
  test.setTimeout(120_000);
  const image = await createSmallAssistantPng(workspace, {
    alt: "Paginated real file image",
    fileName: "paginated-assistant-preview.png",
  });
  const imageAgent = await createSettledMockAgent(workspace, "Paginated image timeline");
  await emitSettledAssistantImage(workspace.client, imageAgent, image);
  await appendSettledTimelineTurns(workspace.client, imageAgent, 40);

  await openAssistantImageTimeline(page, imageAgent);
  await expectAssistantImageNotMounted(page, image);
  await userPagesUntilAssistantImageRenders(page, image);
  await remountAndRecoverAssistantImageFromHistory(page, image);
});

test("a near-10 MiB real assistant PNG renders and the app remains responsive", async ({
  imageWorkspace: workspace,
  page,
}) => {
  test.setTimeout(180_000);
  const image = await createNearTenMegabyteAssistantPng(workspace, {
    alt: "Large real file image",
    fileName: "large-assistant-preview.png",
  });
  const imageAgent = await createSettledMockAgent(workspace, "Large image timeline");
  await emitSettledAssistantImage(workspace.client, imageAgent, image);

  await openAssistantImageTimeline(page, imageAgent);
  await expectAssistantImageRendered(page, image);
  await sendFollowUpAndExpectVisibleResponse(page, {
    prompt: "confirm responsiveness: emit 1 coalesced agent stream updates",
    response: "stress-update-0",
  });
});
