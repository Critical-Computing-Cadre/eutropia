import { type FlowView, type Question, resolvedText } from "@eutropia/core";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { missing, needsAnswerText, type Values } from "./flow";
import { Card, MainButton } from "./Shell";
import { theme } from "./theme";

function Scale(props: {
  question: Extract<Question, { kind: "scale" }>;
  value: string | number | undefined;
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
  value: string | number | undefined;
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

/**
 * A page of questions. Continue can always be pressed: with something missing it says which
 * question, by number, and sends nothing. The server checks the answers again either way.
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
  const [short, setShort] = useState<string[]>([]);

  function set(key: string, value: string | number) {
    setValues((current) => ({ ...current, [key]: value }));
    setShort((current) => current.filter((other) => other !== key));
  }

  function submit() {
    const lacking = missing(questions, values);
    setShort(lacking);
    if (lacking.length === 0) props.onSubmit(values);
  }

  const problem = needsAnswerText(questions, short.length > 0 ? short : props.refused);

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollInside}>
      <Card testID="stage-questions">
        <Text style={styles.title} accessibilityRole="header">
          {props.view.title}
        </Text>
        {questions.map((question, index) => (
          <View key={question.key} style={styles.question} testID={`question-${question.key}`}>
            <Text style={styles.asked}>
              {index + 1}. {resolvedText(question, null)}
              {question.optional && <Text style={styles.optional}> Optional</Text>}
            </Text>
            {question.kind === "scale" && (
              <Scale
                question={question}
                value={values[question.key]}
                accent={props.accent}
                onPick={(value) => set(question.key, value)}
              />
            )}
            {question.kind === "choice" && (
              <Choice
                question={question}
                value={values[question.key]}
                accent={props.accent}
                onPick={(value) => set(question.key, value)}
              />
            )}
            {question.kind === "text" && (
              <TextInput
                testID={`input-${question.key}`}
                accessibilityLabel={resolvedText(question, null)}
                multiline
                maxLength={10_000}
                value={String(values[question.key] ?? "")}
                onChangeText={(text) => set(question.key, text)}
                style={styles.box}
              />
            )}
          </View>
        ))}
        <View style={styles.foot}>
          <Text style={styles.problem} testID="needs-answer" accessibilityLiveRegion="polite">
            {problem}
          </Text>
          <MainButton label="Continue" accent={props.accent} onPress={submit} />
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
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16 },
  problem: { flex: 1, fontSize: 14, color: theme.dangerInk },
});
