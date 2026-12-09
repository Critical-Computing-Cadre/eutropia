import { type FlowView, fill } from "@eutropia/core";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { checkStatus, nextTry, wrongText } from "./check";
import { Card, MainButton } from "./Shell";
import { useTexts } from "./texts";
import { theme } from "./theme";

/**
 * A check: one question about the channel, answered by choosing one option, with a few tries.
 * After a wrong try it says so and how many tries are left, with the choice cleared; the app is
 * given a new screen for each try. Once no tries are left it shows the right answer and Continue.
 *
 * A try is sent once: Submit and the options stay off until the server answers, or says it
 * couldn't. The server also counts each try only once, by its number.
 */
export function CheckScreen(props: {
  view: Extract<FlowView, { kind: "check" }>;
  accent: string;
  connected: boolean;
  /** The server couldn't do the last thing asked, so the try can be sent again. */
  failed: boolean;
  /** When the app was last told where the seat is. Anything new from the server unlocks a try. */
  receivedAt: number;
  onTry(option: string, tryNumber: number): void;
  onContinue(): void;
}) {
  const { view } = props;
  const texts = useTexts();
  const status = checkStatus(view);
  const [chosen, setChosen] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const sending = sentAt === props.receivedAt && !props.failed;
  const locked = sending || !props.connected;

  function submit() {
    if (chosen === null || locked) return;
    setSentAt(props.receivedAt);
    props.onTry(chosen, nextTry(view));
  }

  return (
    <Card testID="stage-check">
      <View style={styles.top}>
        <Text style={styles.heading} accessibilityRole="header">
          {view.text}
        </Text>
        {status.kind === "wrong" && (
          <Text
            style={[styles.line, styles.wrong]}
            testID="check-wrong"
            accessibilityLiveRegion="polite"
          >
            {wrongText(status.triesLeft, texts)}
          </Text>
        )}
        {status.kind === "answer" && (
          <Text
            style={[styles.line, styles.answer]}
            testID="check-answer"
            accessibilityLiveRegion="polite"
          >
            {fill(texts.checkAnswer, { answer: status.text })}
          </Text>
        )}
        {status.kind !== "answer" && (
          <View style={styles.options} accessibilityRole="radiogroup">
            {view.options.map((option) => {
              const on = chosen === option.key;
              return (
                <Pressable
                  key={option.key}
                  testID={`check-option-${option.key}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: sending }}
                  disabled={sending}
                  onPress={() => setChosen(option.key)}
                  style={[
                    styles.option,
                    on && { borderColor: props.accent, backgroundColor: theme.chosen },
                  ]}
                >
                  <View style={[styles.dot, on && { borderColor: props.accent }]}>
                    {on && <View style={[styles.fill, { backgroundColor: props.accent }]} />}
                  </View>
                  <Text style={styles.text}>{option.text}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
      {status.kind === "answer" ? (
        <MainButton label={texts.continue} accent={props.accent} onPress={props.onContinue} />
      ) : (
        <MainButton
          testID="check-submit"
          label={texts.submit}
          accent={props.accent}
          disabled={chosen === null || locked}
          onPress={submit}
        />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { gap: 14 },
  heading: { fontSize: 22, fontWeight: "600", color: theme.ink },
  line: {
    fontSize: 15,
    lineHeight: 22,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    overflow: "hidden",
  },
  wrong: { backgroundColor: theme.wrongGround, color: theme.wrongInk },
  answer: { backgroundColor: theme.tint, color: theme.answerInk },
  options: { gap: 8 },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: theme.field,
    alignItems: "center",
    justifyContent: "center",
  },
  fill: { width: 8, height: 8, borderRadius: 4 },
  text: { flexShrink: 1, fontSize: 16, lineHeight: 23, color: theme.ink },
});
