/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { formatLocalDateTime } from "@/schedules/schedule-date-time";
import { QuotaFailureNotice, QuotaResume } from "./quota-resume";

const motion = vi.hoisted(() => ({
  reduced: false,
  withTiming: vi.fn(),
  cancelAnimation: vi.fn(),
}));

const layout = vi.hoisted(() => ({
  cardWidth: 640,
  setCardWidth: null as ((width: number) => void) | null,
}));

// jsdom lays nothing out, so the card's measured width is supplied by the test while
// exercising the card's own compact threshold.
vi.mock("@/hooks/use-container-width", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useContainerWidthBelow: (threshold: number) => {
      const [isBelow, setIsBelow] = useState(layout.cardWidth < threshold);
      useEffect(() => {
        layout.setCardWidth = (width) => setIsBelow(width < threshold);
        return () => {
          layout.setCardWidth = null;
        };
      }, [threshold]);
      return { onLayout: () => {}, isBelow };
    },
  };
});

vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const { useRef } = await import("react");
  return {
    default: { View },
    Easing: { cubic: "cubic", out: (fn: unknown) => fn },
    FadeIn: { duration: () => undefined },
    FadeOut: { duration: () => undefined },
    cancelAnimation: motion.cancelAnimation,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useReducedMotion: () => motion.reduced,
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    withTiming: (value: number, config?: unknown) => {
      motion.withTiming(value, config);
      return value;
    },
  };
});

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
  motion.reduced = false;
  motion.withTiming.mockClear();
  motion.cancelAnimation.mockClear();
  layout.cardWidth = 640;
  layout.setCardWidth = null;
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
  const expectedTime = formatLocalDateTime(reservation.nextRunAt).slice(-5);
  const confirm = await screen.findByText(`${expectedTime} 继续`);
  expect(screen.getByText("5h")).toBeTruthy();
  expect(screen.getByText(/重置 · .* 后/).textContent).toContain(
    formatLocalDateTime(props.failure.resetsAt).slice(-5),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: /Claude 已达上限/ })).toBeNull();
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  client.scheduleList.mockResolvedValue({ schedules: [reservation] });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith({
      workspaceId: "workspace",
      target: reservation.target,
      quotaFailureId: props.failure.id,
      prompt: expect.stringContaining("未完成的任务"),
      name: "自动继续",
      cadence: { type: "once", at: reservation.nextRunAt },
      maxRuns: 1,
    }),
  );
  expect(await screen.findByText(`${expectedTime} 自动继续`)).toBeTruthy();
  expect(screen.getByText(/1h.*后/)).toBeTruthy();
  await waitFor(() => expect(screen.queryByText(`${expectedTime} 继续`)).toBeNull());
});

it("uses an explicit custom time as entered even with a known reset", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "指定时间" }));
  const at = "2030-01-01T09:10:00.000Z";
  fireEvent.change(screen.getByPlaceholderText("YYYY-MM-DD HH:mm"), {
    target: { value: formatLocalDateTime(at) },
  });
  fireEvent.click(screen.getByText(`${formatLocalDateTime(at).slice(-5)} 继续`));
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cadence: { type: "once", at } }),
    ),
  );
});

it("restores a pending continuation and cancels it in the same row", async () => {
  client.scheduleList.mockResolvedValue({ schedules: [reservation] });
  mount();
  const expectedTime = formatLocalDateTime(reservation.nextRunAt).slice(-5);
  const cancel = await screen.findByText("取消");
  await waitFor(() => expect(screen.queryByText(`${expectedTime} 继续`)).toBeNull());
  client.scheduleList.mockResolvedValue({ schedules: [] });
  fireEvent.click(cancel);
  await waitFor(() => expect(client.scheduleDelete).toHaveBeenCalledWith({ id: reservation.id }));
  await screen.findByText(`${expectedTime} 继续`);
  expect(screen.queryByText(/自动继续/)).toBeNull();
});

it("requires a valid future local time when the provider does not supply one", async () => {
  mount({ failure: { id: props.failure.id, resetsAt: null } });
  const field = await screen.findByPlaceholderText("YYYY-MM-DD HH:mm");
  const confirm = await screen.findByText("自动继续");
  fireEvent.change(field, { target: { value: "2029-02-30 11:00" } });
  fireEvent.click(confirm);
  fireEvent.change(field, { target: { value: "2029-02-28 11:00" } });
  fireEvent.click(confirm);
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  const at = "2030-01-03T18:05:00.000Z";
  fireEvent.change(field, { target: { value: formatLocalDateTime(at) } });
  fireEvent.click(screen.getByText(`${formatLocalDateTime(at).slice(5)} 继续`));
  await waitFor(() =>
    expect(client.scheduleCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cadence: { type: "once", at } }),
    ),
  );
});

it("keeps custom scheduling inline after a refused request", async () => {
  mount();
  expect(await screen.findByText("Claude 已达上限")).toBeTruthy();
  expect(client.scheduleCreate).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "指定时间" }));
  const roundedAt = new Date(
    Math.ceil(Date.parse(reservation.nextRunAt) / 60_000) * 60_000,
  ).toISOString();
  client.scheduleCreate.mockResolvedValue({ error: "invalid schedule" });
  fireEvent.click(screen.getByText(`${formatLocalDateTime(roundedAt).slice(-5)} 继续`));
  expect(await screen.findByText("invalid schedule")).toBeTruthy();
  expect(screen.getByPlaceholderText("YYYY-MM-DD HH:mm")).toBeTruthy();
});

it("keeps the original error accessible in history without enabling another schedule", () => {
  const message = "You've hit your session limit";
  render(<QuotaFailureNotice message={message} />);
  expect(screen.queryByText(message)).toBeNull();
  fireEvent.click(screen.getByText("因额度上限暂停"));
  expect(screen.getByText(message)).toBeTruthy();
  expect(client.scheduleList).not.toHaveBeenCalled();
});

it("never offers unfocused, shared or malformed notices for scheduling", () => {
  mount({ failure: undefined });
  mount({ focused: false });
  mount({ serverId: "shared:host" });
  mount({ failure: { id: "bad" } });
  expect(screen.queryByText(/继续/)).toBeNull();
  expect(client.scheduleList).not.toHaveBeenCalled();
});

it("uses the active theme's surface tokens without a card disclosure", async () => {
  mount();
  const card = await screen.findByTestId("quota-resume-card");
  expect(card.style.backgroundColor).toBe("rgb(250, 250, 250)");
  expect(card.style.borderTopColor).toBe("rgb(161, 161, 170)");
  expect(screen.queryByRole("button", { name: /Claude 已达上限/ })).toBeNull();
});

it("shows due status cleanly without awkward remaining wording when the scheduled time arrives", async () => {
  client.scheduleList.mockResolvedValue({
    schedules: [{ ...reservation, nextRunAt: "2030-01-01T08:00:00.000Z" }],
  });
  mount();
  expect(await screen.findByText("即将触发")).toBeTruthy();
  expect(screen.queryByText(/后$/)).toBeNull();
});

it("animates card entrance, custom editor reveal, and failure notice chevron unless reduced motion is enabled", async () => {
  const view = mount();
  const editButton = await screen.findByRole("button", { name: "指定时间" });
  expect(motion.withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 220 }));

  motion.withTiming.mockClear();
  fireEvent.click(editButton);
  expect(motion.withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 180 }));

  view.unmount();
  expect(motion.cancelAnimation).toHaveBeenCalled();

  motion.withTiming.mockClear();
  const notice = render(<QuotaFailureNotice message="limit reached" />);
  fireEvent.click(notice.getByText("因额度上限暂停"));
  expect(motion.withTiming).toHaveBeenCalledWith(180, expect.objectContaining({ duration: 180 }));
  expect(motion.withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 160 }));
  notice.unmount();

  motion.reduced = true;
  motion.withTiming.mockClear();
  const reducedView = mount();
  fireEvent.click(await screen.findByRole("button", { name: "指定时间" }));
  const reducedNotice = render(<QuotaFailureNotice message="limit reached" />);
  fireEvent.click(reducedNotice.getByText("因额度上限暂停"));
  expect(motion.withTiming).not.toHaveBeenCalled();
  reducedNotice.unmount();
  reducedView.unmount();
});

it("stacks summary above full-width actions on narrow cards and restores the single row on wide cards", async () => {
  layout.cardWidth = 358;
  mount();
  const header = await screen.findByTestId("quota-resume-header");
  const editButton = await screen.findByRole("button", { name: "指定时间" });
  const confirmButton = screen.getByRole("button", { name: /\d{2}:\d{2} 继续/ });

  expect(header.style.flexDirection).toBe("column");
  expect(editButton.style.borderTopWidth).toBe("1px");
  expect(confirmButton.style.flexGrow).toBe("1");

  fireEvent.click(editButton);
  expect(screen.getByTestId("quota-resume-edit").style.flexDirection).toBe("column");

  act(() => {
    layout.setCardWidth?.(640);
  });
  expect(screen.getByTestId("quota-resume-header").style.flexDirection).toBe("row");
  expect(screen.getByTestId("quota-resume-edit").style.flexDirection).toBe("row");
  expect(screen.getByRole("button", { name: /\d{2}:\d{2} 继续/ }).style.flexGrow).toBe("");
});
