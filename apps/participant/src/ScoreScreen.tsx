import type { FlowView } from "@eutropia/core";
import { StyleSheet, Text, View } from "react-native";
import { deviationText } from "./flow";
import { Card, MainButton } from "./Shell";
import { theme } from "./theme";

/**
 * How a round went, the same for both people: whether the drawing reached the finish, and how far
 * it was from the route. It never says whether the two maps were the same.
 */
export function ScoreScreen(props: {
  view: Extract<FlowView, { kind: "score" }>;
  accent: string;
  onContinue(): void;
}) {
  const { view } = props;
  return (
    <Card testID="stage-score">
      <Text style={styles.heading} accessibilityRole="header">
        How your team did in round {view.round}
      </Text>
      <View>
        <View style={[styles.stat, styles.divided]}>
          <Text style={styles.label}>Reached the finish</Text>
          <Text style={styles.value} testID="score-reached">
            {view.reached ? "Yes" : "No"}
          </Text>
        </View>
        <View style={styles.stat}>
          <Text style={styles.label}>How far the drawing was from the route, on average</Text>
          <Text style={styles.value} testID="score-deviation">
            {deviationText(view.deviationPct)}
          </Text>
        </View>
      </View>
      <MainButton label="Continue" accent={props.accent} onPress={props.onContinue} />
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 22, fontWeight: "600", color: theme.ink },
  stat: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 16,
    paddingVertical: 14,
  },
  divided: { borderBottomWidth: 1, borderBottomColor: theme.line },
  label: { flexShrink: 1, fontSize: 16, lineHeight: 23, color: theme.ink },
  value: {
    flexShrink: 0,
    fontSize: 16,
    fontWeight: "700",
    color: theme.ink,
    fontVariant: ["tabular-nums"],
  },
});
