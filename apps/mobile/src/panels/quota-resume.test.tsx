/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { formatLocalDateTime } from "@/schedules/schedule-date-time";
import { QuotaFailureNotice, QuotaResume } from "./quota-resume";

vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHosts: () => [],
  useHostRuntimeIsConnected: () => true,
}));

const client = {
  scheduleCreate: vi.fn(),
  scheduleList: vi.fn(),
  scheduleDelete: vi.fn(),
};
const props = {
  serverId: "host",
  workspaceId: "workspace",
  agentId: "11111111-1111-4111-8111-111111111111",
  provider: "claude",
  focused: true,
  failure: {
    id: "22222222-2222-4222-8222-222222222222",
    resetsAt: "2030-01-01T09:00:12Z",
    window: "5h",
  },
};
const reservation = {
  id: "continuation",
  target: { type: "agent", agentId: props.agentId },
  quotaFailureId: props.failure.id,
  status: "active",
  nextRunAt: "2030-01-01T09:02:12.000Z",
};
let queries: QueryClient;

function mount(overrides: Partial<React.ComponentProps<typeof QuotaResume>> = {}) {
  return render(
    <QueryClientProvider client={queries}>
      <QuotaResume {...props} {...overrides} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-01T08:00:12Z"));
  await i18n.changeLanguage("zh-CN");
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSessionStore.getState().initializeSession("host", client as unknown as DaemonClient);
  client.scheduleList.mockResolvedValue({ schedules: [] });
  client.scheduleCreate.mockResolvedValue({ schedule: reservation });
  client.scheduleDelete.mockResolvedValue({ error: null });
});

afterEach(() => {
  cleanup();
  queries.clear();
  useSessionStore.setState({ sessions: {} });
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the provider reset and schedules one continuation two minutes later", async () => {
  mount();
  const confirm = await screen.findByText("到时自动接力");
  expect(screen.getByText("5h")).toBeTruthy();
  expect(screen.getByText(/预计 .* 恢复/).textContent).toContain(
    formatLocalDateTime(props.failure.resetsAt).slice(-5),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  client.scheduleList.mockResolvedValue({ schedules: [reservation] });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith({
      workspaceId: "workspace",
      target: reservation.target,
      quotaFailureId: props.failure.id,
      prompt: expect.stringContaining("未完成的任务"),
      name: "定时接力",
      cadence: { type: "once", at: reservation.nextRunAt },
      maxRuns: 1,
    }),
  );
  expect((await screen.findByText(/自动继续.*1h/)).textContent).toContain(
    formatLocalDateTime(reservation.nextRunAt).slice(-5),
  );
  await waitFor(() => expect(screen.queryByText("到时自动接力")).toBeNull());
});

it("uses an explicit custom time as entered even with a known reset", async () => {
  mount();
  fireEvent.click(await screen.findByText("自定义时间"));
  const at = "2030-01-01T09:10:00.000Z";
  fireEvent.change(screen.getByPlaceholderText("YYYY-MM-DD HH:mm"), {
    target: { value: formatLocalDateTime(at) },
  });
  fireEvent.click(screen.getByText("到时自动接力"));
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cadence: { type: "once", at } }),
    ),
  );
});

it("restores a pending continuation and cancels it in the same row", async () => {
  client.scheduleList.mockResolvedValue({ schedules: [reservation] });
  mount();
  const cancel = await screen.findByText("取消接力");
  await waitFor(() => expect(screen.queryByText("到时自动接力")).toBeNull());
  client.scheduleList.mockResolvedValue({ schedules: [] });
  fireEvent.click(cancel);
  await waitFor(() => expect(client.scheduleDelete).toHaveBeenCalledWith({ id: reservation.id }));
  await screen.findByText("到时自动接力");
  expect(screen.queryByText("已预约接力")).toBeNull();
});

it("requires a valid future local time when the provider does not supply one", async () => {
  mount({ failure: { id: props.failure.id, resetsAt: null } });
  const field = await screen.findByPlaceholderText("YYYY-MM-DD HH:mm");
  const confirm = await screen.findByText("到时自动接力");
  fireEvent.change(field, { target: { value: "2029-02-30 11:00" } });
  fireEvent.click(confirm);
  fireEvent.change(field, { target: { value: "2029-02-28 11:00" } });
  fireEvent.click(confirm);
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  const at = "2030-01-03T18:05:00.000Z";
  fireEvent.change(field, { target: { value: formatLocalDateTime(at) } });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cadence: { type: "once", at } }),
    ),
  );
});

it("keeps details and custom scheduling inline after a refused request", async () => {
  mount();
  const title = await screen.findByText("Claude 订阅额度已用完");
  fireEvent.click(title);
  expect(screen.getByText(/预计恢复时间后 2 分钟接力/)).toBeTruthy();
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("自定义时间"));
  client.scheduleCreate.mockResolvedValue({ error: "invalid schedule" });
  fireEvent.click(screen.getByText("到时自动接力"));
  expect(await screen.findByText("invalid schedule")).toBeTruthy();
  expect(screen.getByPlaceholderText("YYYY-MM-DD HH:mm")).toBeTruthy();
});

it("keeps the original error accessible in history without enabling another schedule", () => {
  const message = "You've hit your session limit";
  render(<QuotaFailureNotice message={message} />);
  expect(screen.queryByText(message)).toBeNull();
  fireEvent.click(screen.getByText("额度用尽，任务暂停"));
  expect(screen.getByText(message)).toBeTruthy();
  expect(client.scheduleList).not.toHaveBeenCalled();
});

it("never offers unfocused, shared or malformed notices for scheduling", () => {
  mount({ failure: undefined });
  mount({ focused: false });
  mount({ serverId: "shared:host" });
  mount({ failure: { id: "bad" } });
  expect(screen.queryByText("到时自动接力")).toBeNull();
  expect(client.scheduleList).not.toHaveBeenCalled();
});
