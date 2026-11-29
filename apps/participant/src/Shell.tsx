import type { Flow } from "@eutropia/core";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { clockText, secondsLeft } from "./flow";
import { theme } from "./theme";

/** The steady clock: it only goes forward, whatever happens to the device's date and time. */
export function steadyNow(): number {
  return performance.now();
}

export interface ToldFlow extends Flow {
  /** The steady clock's reading when this arrived. */
  receivedAt: number;
}

/** Whole seconds left in the activity on screen, or null if there's no end to count down to. */
export function useSecondsLeft(flow: ToldFlow | null): number | null {
  const endsAt = flow?.view.kind === "activity" ? flow.view.endsAt : null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!endsAt) return;
    const timer = setInterval(() => tick((count) => count + 1), 250);
    return () => clearInterval(timer);
  }, [endsAt]);
  if (!flow || !endsAt) return null;
  return secondsLeft(endsAt, flow.now, flow.receivedAt, steadyNow());
}

/** Shown for the last half minute, so the end doesn't come as a surprise. */
const NEARLY_OVER = 30;

/**
 * The frame every screen sits in: the study's title, where someone is, the timer, and the place
 * for reporting a problem and leaving. Those two do nothing yet, and say so by being disabled.
 */
export function Shell(props: {
  title: string;
  flow: ToldFlow | null;
  connected: boolean;
  /** The server couldn't do the last thing asked. */
  failed: boolean;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const wide = width >= theme.narrow;
  const left = useSecondsLeft(props.flow);
  const view = props.flow?.view;
  // Counting stages only helps where there's something to finish: not in the chat, not at the end.
  const counted = view && view.of > 1 && view.kind !== "activity" && view.kind !== "end";

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <View style={styles.titles}>
          <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
            {props.title}
          </Text>
          {counted && (
            <Text style={styles.step} testID="step">
              Step {view.step} of {view.of}
            </Text>
          )}
        </View>
        <View style={styles.right}>
          {left !== null && (
            <Text
              testID="timer"
              accessibilityRole="timer"
              style={[styles.timer, left <= NEARLY_OVER && styles.timerSoon]}
            >
              {clockText(left)} left
            </Text>
          )}
          {wide && (
            <>
              <Pressable
                disabled
                accessibilityRole="button"
                accessibilityState={{ disabled: true }}
              >
                <Text style={styles.quiet}>Report a problem</Text>
              </Pressable>
              <Pressable
                disabled
                accessibilityRole="button"
                accessibilityState={{ disabled: true }}
              >
                <Text style={styles.quiet}>Leave the study</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
      <Text
        testID="connection"
        style={[styles.strip, !props.connected && props.flow !== null && styles.stripOn]}
      >
        {props.connected || props.flow === null ? "" : "Reconnecting…"}
      </Text>
      {props.failed && props.connected && (
        <Text testID="failed" style={[styles.strip, styles.stripOn]} accessibilityRole="alert">
          That didn't go through. Please try again.
        </Text>
      )}
      <View style={styles.body}>{props.children}</View>
    </View>
  );
}

/** A white card in the middle of the screen, for pages, questions and waiting. */
export function Card(props: { children: ReactNode; testID: string }) {
  return (
    <View style={styles.card} testID={props.testID}>
      {props.children}
    </View>
  );
}

/** The one main button on a screen. */
export function MainButton(props: {
  label: string;
  accent: string;
  onPress(): void;
  testID?: string;
}) {
  return (
    <Pressable
      testID={props.testID ?? "continue-button"}
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: props.accent },
        pressed && styles.pressed,
      ]}
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.ground },
  bar: {
    minHeight: 56,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    backgroundColor: theme.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.line,
  },
  titles: { flexDirection: "row", alignItems: "baseline", gap: 14, flexShrink: 1 },
  title: { fontSize: 16, fontWeight: "600", color: theme.ink, flexShrink: 1 },
  step: { fontSize: 14, color: theme.muted },
  right: { flexDirection: "row", alignItems: "center", gap: 18 },
  timer: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: theme.tint,
    color: theme.ink,
    fontSize: 15,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  timerSoon: { backgroundColor: theme.warnGround, color: theme.warnInk },
  quiet: { fontSize: 14, color: theme.muted, opacity: 0.55 },
  strip: { fontSize: 13, textAlign: "center", color: theme.warnInk, height: 0 },
  stripOn: { height: "auto", paddingVertical: 7, backgroundColor: theme.warnGround },
  body: { flex: 1, alignItems: "center" },
  card: {
    width: "100%",
    maxWidth: 640,
    marginTop: 28,
    padding: 32,
    gap: 24,
    backgroundColor: theme.surface,
    borderRadius: theme.radius,
    borderWidth: 1,
    borderColor: theme.line,
  },
  button: {
    alignSelf: "flex-end",
    minHeight: 46,
    paddingHorizontal: 26,
    borderRadius: 23,
    justifyContent: "center",
  },
  pressed: { opacity: 0.85 },
  buttonText: { color: theme.onAccent, fontSize: 16, fontWeight: "600" },
});
