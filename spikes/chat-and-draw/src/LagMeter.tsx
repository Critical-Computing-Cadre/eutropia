import { StyleSheet, Text, View } from "react-native";

export interface Lag {
  count: number;
  total: number;
  longest: number;
}

export const noLag: Lag = { count: 0, total: 0, longest: 0 };

export function addLag(lag: Lag, ms: number): Lag {
  return { count: lag.count + 1, total: lag.total + ms, longest: Math.max(lag.longest, ms) };
}

/** Shows how far the drawn line trails the finger or mouse. */
export function LagMeter({ lag }: { lag: Lag }) {
  const average = lag.count === 0 ? 0 : lag.total / lag.count;
  return (
    <View style={styles.meter} pointerEvents="none">
      <Text style={styles.text}>
        lag: longest {lag.longest.toFixed(0)} ms, average {average.toFixed(1)} ms, {lag.count}{" "}
        points
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  meter: {
    position: "absolute",
    right: 8,
    bottom: 8,
    backgroundColor: "rgba(0,0,0,0.6)",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  text: { color: "#ffffff", fontSize: 12, fontVariant: ["tabular-nums"] },
});
