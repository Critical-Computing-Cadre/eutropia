import type { ShownQuestion } from "@eutropia/core";
import { useRef, useState } from "react";
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { isSlide, sliderValue } from "./answers";
import { useTexts } from "./texts";
import { theme } from "./theme";

type NumberQuestion = Extract<ShownQuestion, { kind: "number" }>;

/**
 * A whole number from `min` to `max`, picked by tapping or sliding along a track, with its value
 * shown. It starts with no value, so nothing is suggested. − and + move it by one, for a keyboard
 * and for fine changes. Built from React Native's own touch handling, so it's the same on the web
 * and on a phone.
 *
 * A finger that lands on the track while scrolling the page must never make up an answer. So the
 * track takes a touch only once it moves more across than down, and lets a scroll take it back;
 * a tap sets the value only when it's let go, and a scroll cancels it.
 */
export function Slider(props: {
  question: NumberQuestion;
  value: number | undefined;
  accent: string;
  onChange(value: number): void;
}) {
  const { question, value } = props;
  const texts = useTexts();
  const [width, setWidth] = useState(0);
  // Where the track starts on the page, worked out when a slide begins.
  const origin = useRef(0);
  // The latest of what the handlers need. They're made once, so a slide keeps its state.
  const latest = useRef({ width, question, onChange: props.onChange });
  latest.current = { width, question, onChange: props.onChange };

  function at(x: number) {
    const now = latest.current;
    now.onChange(sliderValue(x, now.width, now.question.min, now.question.max));
  }

  const slides = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gesture) => isSlide(gesture.dx, gesture.dy),
      onPanResponderGrant: (event: GestureResponderEvent) => {
        origin.current = event.nativeEvent.pageX - event.nativeEvent.locationX;
        at(event.nativeEvent.locationX);
      },
      onPanResponderMove: (event: GestureResponderEvent) => {
        at(event.nativeEvent.pageX - origin.current);
      },
      // A scroll can always take the touch back.
      onPanResponderTerminationRequest: () => true,
    }),
  ).current;

  function nudge(by: 1 | -1) {
    const from = value ?? question.min;
    props.onChange(Math.min(question.max, Math.max(question.min, from + by)));
  }

  const share = value === undefined ? 0 : (value - question.min) / (question.max - question.min);

  return (
    <View style={styles.answer}>
      <View style={styles.line}>
        <Text style={styles.end}>{question.min}</Text>
        <View
          testID={`slider-${question.key}`}
          accessibilityRole="adjustable"
          accessibilityLabel={question.text}
          accessibilityValue={{
            min: question.min,
            max: question.max,
            ...(value !== undefined && { now: value }),
          }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) =>
            nudge(event.nativeEvent.actionName === "increment" ? 1 : -1)
          }
          onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
          {...slides.panHandlers}
          style={styles.track}
        >
          {/* A tap, set when it's let go. It's part of the slider, not a control of its own. */}
          <Pressable
            testID={`slider-${question.key}-tap`}
            accessible={false}
            focusable={false}
            onPress={(event) => at(tapX(event))}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.rail} pointerEvents="none">
            <View
              style={[styles.fill, { width: `${share * 100}%`, backgroundColor: props.accent }]}
            />
          </View>
          {value !== undefined && (
            <View
              pointerEvents="none"
              style={[styles.knob, { left: share * width - KNOB / 2, borderColor: props.accent }]}
            />
          )}
        </View>
        <Text style={styles.end}>{question.max}</Text>
        <View style={styles.stepper}>
          <Pressable
            testID={`number-${question.key}-less`}
            accessibilityRole="button"
            accessibilityLabel={texts.sliderLess}
            onPress={() => nudge(-1)}
            style={({ pressed }) => [styles.press, pressed && styles.pressed]}
          >
            <Text style={styles.pressText}>−</Text>
          </Pressable>
          <Text testID={`number-${question.key}-value`} style={styles.value}>
            {value ?? "—"}
          </Text>
          <Pressable
            testID={`number-${question.key}-more`}
            accessibilityRole="button"
            accessibilityLabel={texts.sliderMore}
            onPress={() => nudge(1)}
            style={({ pressed }) => [styles.press, pressed && styles.pressed]}
          >
            <Text style={styles.pressText}>+</Text>
          </Pressable>
        </View>
      </View>
      {(question.minLabel || question.maxLabel) && (
        <View style={styles.ends}>
          <Text style={styles.label}>{question.minLabel ?? ""}</Text>
          <Text style={styles.label}>{question.maxLabel ?? ""}</Text>
        </View>
      )}
    </View>
  );
}

/**
 * Where along the track a tap was let go. On a phone the event says so; on the web a press is a
 * click, which gives the place within the element it landed on, the track.
 */
function tapX(event: GestureResponderEvent): number {
  const native = event.nativeEvent as { locationX?: number; offsetX?: number };
  return native.locationX ?? native.offsetX ?? 0;
}

const KNOB = 22;

const styles = StyleSheet.create({
  answer: { gap: 6 },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  end: { fontSize: 13, color: theme.muted, fontVariant: ["tabular-nums"] },
  // Tall enough to touch; the rail drawn inside it is thin.
  track: { flex: 1, height: 40, justifyContent: "center" },
  rail: { height: 6, borderRadius: 3, backgroundColor: theme.line, overflow: "hidden" },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0 },
  knob: {
    position: "absolute",
    top: (40 - KNOB) / 2,
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    borderWidth: 2,
    backgroundColor: theme.surface,
  },
  stepper: { flexDirection: "row", alignItems: "center", gap: 4 },
  press: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
  },
  pressed: { opacity: 0.6 },
  pressText: { fontSize: 17, color: theme.ink },
  value: {
    minWidth: 36,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: theme.ink,
    fontVariant: ["tabular-nums"],
  },
  ends: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 22 },
  label: { fontSize: 13, color: theme.muted },
});
