import type { FlowView } from "@eutropia/core";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Blocks } from "./Blocks";
import { clockText, secondsSince } from "./flow";
import { Card, steadyNow, type ToldFlow } from "./Shell";
import { theme } from "./theme";

type Lobby = Extract<FlowView, { kind: "lobby" }>;

/** "5 minutes", "90 seconds" */
function limitText(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  return seconds === 60 ? "1 minute" : `${seconds / 60} minutes`;
}

/**
 * Waiting to be matched. It shows how long the wait has been, counting up: a countdown to the
 * limit would read as a countdown to something good. The limit is said once, in words. Nothing
 * here promises pay: that's for the study's own words, which a researcher stands behind.
 */
export function LobbyScreen(props: { view: Lobby; flow: ToldFlow; accent: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const waited = secondsSince(props.view.since, props.flow.now, props.flow.receivedAt, steadyNow());

  return (
    <Card testID="stage-lobby">
      <View style={styles.heading}>
        <ActivityIndicator color={props.accent} accessibilityElementsHidden />
        <Text style={styles.title} accessibilityRole="header">
          Finding you a partner
        </Text>
      </View>
      {props.view.blocks.length > 0 ? (
        <Blocks blocks={props.view.blocks} accent={props.accent} />
      ) : (
        <Text style={styles.text}>
          Keep this page open. The study carries on by itself as soon as someone is ready.
        </Text>
      )}
      <View style={styles.waited}>
        <Text style={styles.waitedLabel}>You've been waiting</Text>
        <Text style={styles.waitedTime} testID="waited" accessibilityRole="timer">
          {clockText(waited)}
        </Text>
      </View>
      {props.view.endsAtLimit ? (
        <Text style={styles.limit} testID="wait-limit">
          If nobody is found within {limitText(props.view.waitSeconds)}, the study ends here.
        </Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: "row", alignItems: "center", gap: 14 },
  title: { fontSize: 24, fontWeight: "600", color: theme.ink, flexShrink: 1 },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
  waited: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    paddingVertical: 16,
    paddingHorizontal: 18,
    borderRadius: 10,
    backgroundColor: theme.tint,
  },
  waitedLabel: { fontSize: 15, color: theme.ink },
  waitedTime: { fontSize: 22, fontWeight: "600", color: theme.ink, fontVariant: ["tabular-nums"] },
  limit: { fontSize: 15, lineHeight: 23, color: theme.muted },
});
