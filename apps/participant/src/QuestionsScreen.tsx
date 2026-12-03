import type { FlowView, Question, ShownQuestion } from "@eutropia/core";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { countText, withZeros } from "./answers";
import { missing, needsAnswerText, skipped, type Values } from "./flow";
import { Card, MainButton } from "./Shell";
import { Slider } from "./Slider";
import { Split } from "./Split";
import { theme } from "./theme";

function Scale(props: {
  question: Extract<Question, { kind: "scale" }>;
  value: Values[string] | undefined;
  accent: string;
  onPick(value: number): void;
}) {
  const { question } = props;
  const points = Array.from(
    { length: question.max - question.min + 1 },
    (_, i) => question.min + i,
  );
  return (
    <View style={styles.answer}>
      <View style={styles.points} accessibilityRole="radiogroup">
        {points.map((point) => {
          const picked = props.value === point;
          return (
            <Pressable
              key={point}
              testID={`option-${question.key}-${point}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: picked }}
              accessibilityLabel={String(point)}
              onPress={() => props.onPick(point)}
              style={[
                styles.point,
                picked && { backgroundColor: props.accent, borderColor: props.accent },
              ]}
            >
              <Text style={[styles.pointText, picked && styles.pickedText]}>{point}</Text>
            </Pressable>
          );
        })}
      </View>
      {(question.minLabel || question.maxLabel) && (
        <View style={styles.ends}>
          <Text style={styles.end}>{question.minLabel ?? ""}</Text>
          <Text style={styles.end}>{question.maxLabel ?? ""}</Text>
        </View>
      )}
    </View>
  );
}

function Choice(props: {
  question: Extract<Question, { kind: "choice" }>;
  value: Values[string] | undefined;
  accent: string;
  onPick(value: string): void;
}) {
  return (
    <View style={styles.options} accessibilityRole="radiogroup">
      {props.question.options.map((option) => {
        const picked = props.value === option.key;
        return (
          <Pressable
            key={option.key}
            testID={`option-${props.question.key}-${option.key}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: picked }}
            onPress={() => props.onPick(option.key)}
            style={[styles.option, picked && { borderColor: props.accent, borderWidth: 2 }]}
          >
            <View style={[styles.dot, picked && { borderColor: props.accent }]}>
              {picked && <View style={[styles.dotOn, { backgroundColor: props.accent }]} />}
            </View>
            <Text style={styles.optionText}>{option.text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A question's text answer, which stops at its most characters and counts them if it has one. */
function TextAnswer(props: {
  question: Extract<ShownQuestion, { kind: "text" }>;
  value: Values[string] | undefined;
  onChange(text: string): void;
}) {
  const { question } = props;
  const text = typeof props.value === "string" ? props.value : "";
  return (
    <View style={styles.answer}>
      <TextInput
        testID={`input-${question.key}`}
        accessibilityLabel={question.text}
        multiline
        maxLength={question.maxLength ?? 10_000}
        value={text}
        onChangeText={props.onChange}
        style={styles.box}
      />
      {question.maxLength !== undefined && (
        <Text style={styles.count} testID={`count-${question.key}`}>
          {countText(text, question.maxLength)}
        </Text>
      )}
    </View>
  );
}

/**
 * A page of questions. Continue is off until every required question is answered and every split
 * adds up. Meanwhile, a question passed over on the way down is named by its number. The server
 * checks the answers again either way, and names any it refuses.
 */
export function QuestionsScreen(props: {
  view: Extract<FlowView, { kind: "questions" }>;
  accent: string;
  /** Question keys the server refused, if it did. */
  refused: string[];
  onSubmit(values: Values): void;
}) {
  const { questions } = props.view;
  const [values, setValues] = useState<Values>({});

  function set(key: string, value: Values[string]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  const ready = missing(questions, values).length === 0;

  function submit() {
    if (!ready) return;
    // A split's rows not given are sent as zeros, so the server has every row.
    const sent: Values = { ...values };
    for (const question of questions) {
      const value = values[question.key];
      if (question.kind === "split" && typeof value === "object") {
        sent[question.key] = withZeros(question, value);
      }
    }
    props.onSubmit(sent);
  }

  const problem = needsAnswerText(
    questions,
    props.refused.length > 0 ? props.refused : skipped(questions, values),
  );

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollInside}>
      <Card testID="stage-questions">
        <Text style={styles.title} accessibilityRole="header">
          {props.view.title}
        </Text>
        {questions.map((question, index) => {
          const value = values[question.key];
          return (
            <View key={question.key} style={styles.question} testID={`question-${question.key}`}>
              <Text style={styles.asked}>
                {index + 1}. {question.text}
                {question.optional && <Text style={styles.optional}> Optional</Text>}
              </Text>
              {question.kind === "scale" && (
                <Scale
                  question={question}
                  value={value}
                  accent={props.accent}
                  onPick={(picked) => set(question.key, picked)}
                />
              )}
              {question.kind === "choice" && (
                <Choice
                  question={question}
                  value={value}
                  accent={props.accent}
                  onPick={(picked) => set(question.key, picked)}
                />
              )}
              {question.kind === "text" && (
                <TextAnswer
                  question={question}
                  value={value}
                  onChange={(text) => set(question.key, text)}
                />
              )}
              {question.kind === "number" && (
                <Slider
                  question={question}
                  value={typeof value === "number" ? value : undefined}
                  accent={props.accent}
                  onChange={(picked) => set(question.key, picked)}
                />
              )}
              {question.kind === "split" && (
                <Split
                  question={question}
                  value={typeof value === "object" ? value : undefined}
                  onChange={(rows) => set(question.key, rows)}
                />
              )}
            </View>
          );
        })}
        <View style={styles.foot}>
          <Text style={styles.problem} testID="needs-answer" accessibilityLiveRegion="polite">
            {problem}
          </Text>
          <MainButton label="Continue" accent={props.accent} onPress={submit} disabled={!ready} />
        </View>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { alignSelf: "stretch" },
  scrollInside: { alignItems: "center", paddingBottom: 28 },
  title: { fontSize: 24, fontWeight: "600", color: theme.ink },
  question: { gap: 12 },
  asked: { fontSize: 16, fontWeight: "500", lineHeight: 23, color: theme.ink },
  optional: { fontWeight: "400", color: theme.muted },
  answer: { gap: 8 },
  points: { flexDirection: "row", gap: 6 },
  point: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: theme.field,
    borderRadius: 10,
    backgroundColor: theme.surface,
  },
  pointText: { fontSize: 16, color: theme.ink },
  pickedText: { color: theme.onAccent, fontWeight: "600" },
  ends: { flexDirection: "row", justifyContent: "space-between" },
  end: { fontSize: 13, color: theme.muted },
  options: { gap: 8 },
  option: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    borderWidth: 1.5,
    borderColor: theme.field,
    borderRadius: 10,
  },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: theme.field,
    alignItems: "center",
    justifyContent: "center",
  },
  dotOn: { width: 9, height: 9, borderRadius: 5 },
  optionText: { fontSize: 16, color: theme.ink },
  box: {
    minHeight: 84,
    padding: 12,
    borderWidth: 1.5,
    borderColor: theme.field,
    borderRadius: 10,
    fontSize: 16,
    color: theme.ink,
    textAlignVertical: "top",
  },
  count: { alignSelf: "flex-end", fontSize: 13, color: theme.muted },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16 },
  problem: { flex: 1, fontSize: 14, color: theme.dangerInk },
});
