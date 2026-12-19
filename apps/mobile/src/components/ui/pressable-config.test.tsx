// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import { expect, it, vi } from "vitest";

// patches/react-native-web+*.patch: Pressable must take its config at commit. Upstream applies it
// in a passive effect, so a press landing between commit and that effect hits the previous
// `disabled`/`onPress`. Under CI load that window swallowed retries after async failures.
it("presses with the committed config when the press follows an async update", async () => {
  const onPress = vi.fn();
  let enable = () => {};
  function Probe() {
    const [disabled, setDisabled] = useState(true);
    enable = () => setDisabled(false);
    return (
      <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}>
        <Text>go</Text>
      </Pressable>
    );
  }
  const view = render(<Probe />);
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false; // as while waitFor polls
  try {
    const pressed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        view.getByRole("button").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        resolve();
      });
      observer.observe(view.container, { attributes: true, childList: true, subtree: true });
    });
    enable();
    await pressed;
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  expect(onPress).toHaveBeenCalledOnce();
});
