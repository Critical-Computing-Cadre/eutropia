import { type FlowView, fill } from "@eutropia/core";
import { StyleSheet, Text, View } from "react-native";
import { Card, MainButton } from "./Shell";
import { useTexts } from "./texts";
import { theme } from "./theme";

/**
 * What the partner left for this person, shown after the debrief: each item's label, with a
 * note's words quoted under it. A request has no words. With nothing left, the study's empty line.
 */
export function HeldScreen(props: {
  view: Extract<FlowView, { kind: "held" }>;
  accent: string;
  onContinue(): void;
}) {
  const { view } = props;
  const texts = useTexts();
  return (
    <Card testID="stage-held">
      <Text style={styles.heading} accessibilityRole="header">
        {view.title}
      </Text>
      {view.items.length === 0 && (
        <Text style={styles.empty} testID="held-empty">
          {view.empty}
        </Text>
      )}
      {view.items.map((item, index) => (
        // An item can be added while the page is open, since the partner's flow is bumped, and by the
        // order it may land among the others. An item holds no state of its own, only text, so the
        // place is a safe key: a shifted item just shows its new text.
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={index}
          testID="held-item"
          style={[styles.item, { borderLeftColor: props.accent }]}
        >
          <Text style={styles.label}>{item.label}</Text>
          {item.text !== null && (
            <Text style={styles.quote}>{fill(texts.heldQuote, { text: item.text })}</Text>
          )}
        </View>
      ))}
      <View style={styles.foot}>
        <MainButton label={texts.continue} accent={props.accent} onPress={props.onContinue} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 24, fontWeight: "600", color: theme.ink },
  empty: { fontSize: 16, lineHeight: 25, color: theme.muted },
  item: { borderLeftWidth: 3, paddingVertical: 4, paddingLeft: 12, gap: 4 },
  label: { fontSize: 15, lineHeight: 22, color: theme.muted },
  quote: { fontSize: 16, lineHeight: 25, color: theme.ink },
  foot: { flexDirection: "row", justifyContent: "flex-end" },
});
