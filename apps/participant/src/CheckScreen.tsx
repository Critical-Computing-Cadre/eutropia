import type { FlowView } from "@eutropia/core";
import { Pressable, StyleSheet, Text } from "react-native";
import { Card, MainButton } from "./Shell";
import { theme } from "./theme";

/**
 * A check: one question about the channel, with a few tries. This is the smallest screen that
 * works, a button for each option; the designed one is still to come.
 */
export function CheckScreen(props: {
  view: Extract<FlowView, { kind: "check" }>;
  accent: string;
  onTry(option: string): void;
  onContinue(): void;
}) {
  const { view } = props;
  const answer = view.options.find((option) => option.key === view.answer);
  return (
    <Card testID="stage-check">
      <Text style={styles.text} accessibilityRole="header">
        {view.text}
      </Text>
      {view.options.map((option) => (
        <Pressable
          key={option.key}
          testID={`check-option-${option.key}`}
          accessibilityRole="button"
          disabled={view.triesLeft === 0}
          onPress={() => props.onTry(option.key)}
          style={({ pressed }) => [styles.option, pressed && styles.pressed]}
        >
          <Text style={styles.text}>{option.text}</Text>
        </Pressable>
      ))}
      {view.last && !view.last.correct && (
        <Text style={styles.text} testID="check-wrong" accessibilityLiveRegion="polite">
          That isn't right.
          {answer ? ` The answer is: ${answer.text}` : " Try again."}
        </Text>
      )}
      {answer && <MainButton label="Continue" accent={props.accent} onPress={props.onContinue} />}
    </Card>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
  option: {
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  pressed: { opacity: 0.6 },
});
