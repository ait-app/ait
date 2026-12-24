import { it, expect, vi, afterEach } from "vitest";
import { subscribePull } from "./github-events";
afterEach(() => {
  vi.useRealTimers();
});
it.each([false, true])(
  "retries a busy host, renews an accepted lease and ignores unrelated pulls (%s)",
  async (watching) => {
    vi.useFakeTimers();
    const off = vi.fn();
    const request = vi.fn(async () => ({ data: { watching } }));
    const refresh = vi.fn();
    const target = { url: "https://github.com/test/repo/pull/7", number: 7, cwd: "/repo" };
    const on = vi.fn();
    on.mockReturnValue(off);
    const leave = subscribePull(
      { on, checkoutGithubBrowse: request } as unknown as Parameters<typeof subscribePull>[0],
      target,
      refresh,
    );
    const notify = on.mock.calls[0][1];
    notify({ payload: { url: "another", changes: 1 } });
    notify({ payload: { url: target.url, changes: 2 } });
    expect(refresh.mock.calls).toEqual([[2]]);
    await vi.advanceTimersByTimeAsync(12000);
    leave();
    await vi.advanceTimersByTimeAsync(60000);
    expect(request).toHaveBeenCalledTimes(watching ? 2 : 3);
    expect(off).toHaveBeenCalledOnce();
  },
);

it("retries transport failures with a cap and stops only on explicit lack of support", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockRejectedValue(new Error("offline"));
  const leave = subscribePull(
    { on: () => () => {}, checkoutGithubBrowse: request } as unknown as Parameters<
      typeof subscribePull
    >[0],
    { url: "https://github.com/a/b/pull/1", cwd: "/repo", number: 1 },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(26000); // virtual time
  expect(request).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(179999); // virtual time
  expect(request).toHaveBeenCalledTimes(5);
  request
    .mockResolvedValueOnce({ data: { watching: true } })
    .mockResolvedValueOnce({ data: { watching: false } })
    .mockResolvedValueOnce({ data: { watching: false, unsupported: true } });
  await vi.advanceTimersByTimeAsync(1 + 12000 + 2000); // virtual time
  expect(request).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(180000); // virtual time
  expect(request).toHaveBeenCalledTimes(8);
  leave();
});
