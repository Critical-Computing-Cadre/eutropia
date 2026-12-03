import type { ShownQuestion } from "@eutropia/core";
import { useRef, useState } from "react";
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { sliderValue } from "./answers";
import { theme } from "./theme";

type NumberQuestion = Extract<ShownQuestion, { kind: "number" }>;

/**
 * A whole number from `min` to `max`, picked by touching or dragging along a track, with its value
 * shown. It starts with no value, so nothing is suggested. − and + move it by one, for a keyboard
 * and for fine changes. Built from React Native's own touch handling, so it's the same on the web
 * and on a phone.
 */
export function Slider(props: {
  question: NumberQuestion;
  value: number | undefined;
  accent: string;
  onChange(value: number): void;
}) {
  const { question, value } = props;
  const [width, setWidth] = useState(0);
  // Where the track starts on the page, worked out when a touch begins.
  const origin = useRef(0);

  function at(event: GestureResponderEvent) {
    props.onChange(
      sliderValue(event.nativeEvent.pageX - origin.current, width, question.min, question.max),
    );
  }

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
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={(event) => {
            origin.current = event.nativeEvent.pageX - event.nativeEvent.locationX;
            at(event);
          }}
          onResponderMove={at}
          style={styles.track}
        >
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
            accessibilityLabel="One less"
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
            accessibilityLabel="One more"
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
