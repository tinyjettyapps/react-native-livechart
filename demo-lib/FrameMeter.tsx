import { useEffect, useImperativeHandle, type Ref } from "react";
import { StyleSheet, TextInput } from "react-native";
import Animated, {
  useAnimatedProps,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";

import {
  createFrameStats,
  formatFrameReadout,
  recordFrame,
  resetFrameStats,
  summarizeFrames,
} from "./frameStats";
import { demoStyles } from "./styles";

const PUBLISH_MS = 1000;
const COLLECTING = { ui: "Collecting frames…", js: " " };

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

export interface FrameMeterHandle {
  reset: () => void;
}

/**
 * One readout line. Kept single-line because Reanimated's web runtime only
 * applies the `text` prop to an `<input>`, not to a multiline `<textarea>`.
 */
function ReadoutLine({
  testID,
  text,
}: {
  testID: string;
  text: SharedValue<string>;
}) {
  const animatedProps = useAnimatedProps(() => {
    const value = text.get();
    return { text: value, defaultValue: value };
  });
  return (
    <AnimatedTextInput
      testID={testID}
      editable={false}
      underlineColorAndroid="transparent"
      style={[demoStyles.scrubReadout, styles.line]}
      animatedProps={animatedProps}
    />
  );
}

/**
 * UI-thread and JS-thread frame-rate readout.
 *
 * The text is pushed with `useAnimatedProps`, so updating it never re-renders
 * the screen around it. That pattern leaks native memory on iOS when the value
 * changes often (see `AnimatedTrendTextInput`), so the string is rebuilt only
 * once per `PUBLISH_MS`, never per frame.
 */
export function FrameMeter({ ref }: { ref?: Ref<FrameMeterHandle> }) {
  const stats = useSharedValue(createFrameStats());
  const sincePublish = useSharedValue(0);
  const jsFps = useSharedValue<number | null>(null);
  const uiLine = useSharedValue(COLLECTING.ui);
  const jsLine = useSharedValue(COLLECTING.js);

  useImperativeHandle(
    ref,
    () => ({
      reset: () => {
        stats.modify((s) => {
          "worklet";
          resetFrameStats(s);
          return s;
        }, false);
        sincePublish.set(0);
        uiLine.set(COLLECTING.ui);
        jsLine.set(COLLECTING.js);
      },
    }),
    [stats, sincePublish, uiLine, jsLine],
  );

  useFrameCallback(({ timeSincePreviousFrame }) => {
    if (timeSincePreviousFrame === null) return;
    stats.modify((s) => {
      "worklet";
      recordFrame(s, timeSincePreviousFrame);
      return s;
    }, false);
    const elapsed = sincePublish.get() + timeSincePreviousFrame;
    if (elapsed < PUBLISH_MS) {
      sincePublish.set(elapsed);
      return;
    }
    sincePublish.set(0);
    const lines = formatFrameReadout(summarizeFrames(stats.get()), jsFps.get());
    uiLine.set(lines.ui);
    jsLine.set(lines.js);
  });

  // JS-thread rate: count this thread's animation frames over one-second spans.
  useEffect(() => {
    let frames = 0;
    let since: number | null = null;
    let handle = 0;
    const onFrame = (now: number) => {
      if (since === null) {
        since = now;
      } else {
        frames += 1;
        if (now - since >= PUBLISH_MS) {
          jsFps.set((frames * 1000) / (now - since));
          frames = 0;
          since = now;
        }
      }
      handle = requestAnimationFrame(onFrame);
    };
    handle = requestAnimationFrame(onFrame);
    return () => cancelAnimationFrame(handle);
  }, [jsFps]);

  return (
    <>
      <ReadoutLine testID="frame-meter-ui" text={uiLine} />
      <ReadoutLine testID="frame-meter-js" text={jsLine} />
    </>
  );
}

const styles = StyleSheet.create({
  // Two stacked lines, aligned with the screen heading.
  line: { padding: 0, paddingHorizontal: 4, marginBottom: 2 },
});
