import type { FlowView } from "@eutropia/core";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Card, MainButton } from "./Shell";
import { useTexts } from "./texts";
import { theme } from "./theme";

type Told = Extract<FlowView, { kind: "told" }>;

/**
 * Before a chat with an AI: the person is told their partner is one, and can leave instead.
 * The study can hide this, and `study validate` warns when it does.
 */
export function TellingScreen(props: {
  view: Told;
  accent: string;
  onStart(): void;
  onLeave(): void;
}) {
  const texts = useTexts();
  return (
    <Card testID="stage-told">
      <Text style={styles.heading} accessibilityRole="header">
        {texts.toldTitle}
      </Text>
      <Text style={styles.text} testID="told-why">
        {props.view.why === "fallback" ? texts.toldFallback : texts.toldAlways}
      </Text>
      <Text style={styles.note}>{texts.toldNote}</Text>
      <View style={styles.buttons}>
        <Pressable
          testID="told-leave"
          accessibilityRole="button"
          onPress={props.onLeave}
          style={({ pressed }) => [styles.quiet, pressed && styles.pressed]}
        >
          <Text style={styles.quietText}>{texts.leaveStudy}</Text>
        </Pressable>
        <MainButton label={texts.startChat} accent={props.accent} onPress={props.onStart} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 24, fontWeight: "600", color: theme.ink },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
  note: { fontSize: 15, lineHeight: 23, color: theme.muted },
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  quiet: { paddingVertical: 10, paddingHorizontal: 4 },
  quietText: { fontSize: 16, color: theme.muted, textDecorationLine: "underline" },
  pressed: { opacity: 0.6 },
});
