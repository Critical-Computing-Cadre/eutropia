import { fill, type Question } from "@eutropia/core";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  amountText,
  parseAmount,
  type SplitValues,
  splitReady,
  splitTotalText,
  stepped,
} from "./answers";
import { useTexts } from "./texts";
import { theme } from "./theme";

type SplitQuestion = Extract<Question, { kind: "split" }>;

/** What can be typed into a row: digits, and for money a dollar sign, a point and two places. */
function typeable(text: string, unit: SplitQuestion["unit"]): boolean {
  return unit === "points" ? /^\d*$/.test(text) : /^\$?\d*(\.\d{0,2})?$/.test(text);
}

/**
 * A total shared out among rows. Each row can be typed into or stepped with − and +, and the
 * running total underneath says how far there is to go. A row not given counts as nothing.
 */
export function Split(props: {
  question: SplitQuestion;
  value: SplitValues | undefined;
  onChange(value: SplitValues): void;
}) {
  const { question } = props;
  const texts = useTexts();
  const value = props.value ?? {};
  // What's being typed into a row, kept as typed until the row is left.
  const [typing, setTyping] = useState<Record<string, string>>({});
  const ready = splitReady(question, value);
  const total = splitTotalText(question, value, texts);

  function type(row: string, text: string) {
    if (!typeable(text, question.unit)) return;
    setTyping((current) => ({ ...current, [row]: text }));
    const amount = parseAmount(text, question.unit);
    const { [row]: _, ...others } = value;
    props.onChange(amount === null ? others : { ...others, [row]: amount });
  }

  function leave(row: string) {
    setTyping(({ [row]: _, ...others }) => others);
  }

  function step(row: string, direction: 1 | -1) {
    leave(row);
    props.onChange({ ...value, [row]: stepped(value[row], direction, question.step) });
  }

  return (
    <View style={styles.split}>
      {question.rows.map((row, index) => {
        const amount = value[row.key];
        const shown = typing[row.key] ?? (amount === undefined ? "" : amountText(question, amount));
        return (
          <View key={row.key} style={[styles.row, index > 0 && styles.ruled]}>
            <Text style={styles.label}>{row.text}</Text>
            <View style={styles.stepper}>
              <Pressable
                testID={`split-${question.key}-${row.key}-less`}
                accessibilityRole="button"
                accessibilityLabel={fill(texts.splitLess, { row: row.text })}
                onPress={() => step(row.key, -1)}
                style={({ pressed }) => [styles.press, pressed && styles.pressed]}
              >
                <Text style={styles.pressText}>−</Text>
              </Pressable>
              <TextInput
                testID={`split-${question.key}-${row.key}`}
                accessibilityLabel={row.text}
                value={shown}
                placeholder={amountText(question, 0)}
                placeholderTextColor={theme.field}
                keyboardType={question.unit === "cents" ? "decimal-pad" : "number-pad"}
                inputMode={question.unit === "cents" ? "decimal" : "numeric"}
                maxLength={8}
                onChangeText={(text) => type(row.key, text)}
                onBlur={() => leave(row.key)}
                style={styles.amount}
              />
              <Pressable
                testID={`split-${question.key}-${row.key}-more`}
                accessibilityRole="button"
                accessibilityLabel={fill(texts.splitMore, { row: row.text })}
                onPress={() => step(row.key, 1)}
                style={({ pressed }) => [styles.press, pressed && styles.pressed]}
              >
                <Text style={styles.pressText}>+</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
      <View style={styles.foot}>
        <Text
          testID={`split-total-${question.key}`}
          accessibilityLabel={fill(texts.splitTotalLabel, { total })}
          accessibilityLiveRegion="polite"
          style={[styles.total, { color: ready ? theme.online : theme.warnInk }]}
        >
          {total}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  split: { borderWidth: 1, borderColor: theme.line, borderRadius: 10, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  ruled: { borderTopWidth: 1, borderTopColor: theme.line },
  label: { flex: 1, fontSize: 15, lineHeight: 21, color: theme.ink },
  stepper: { flexDirection: "row", alignItems: "center", gap: 4 },
  press: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
    backgroundColor: theme.surface,
  },
  pressed: { opacity: 0.6 },
  pressText: { fontSize: 18, color: theme.ink },
  amount: {
    width: 64,
    height: 36,
    textAlign: "center",
    borderWidth: 1,
    borderColor: theme.field,
    borderRadius: 8,
    fontSize: 16,
    color: theme.ink,
    fontVariant: ["tabular-nums"],
  },
  foot: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: theme.ground,
    borderTopWidth: 1,
    borderTopColor: theme.line,
  },
  total: { fontSize: 15, fontWeight: "500", fontVariant: ["tabular-nums"] },
});
