import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { theme } from "./theme";

/** The longest report the server takes. */
const MAX_REPORT_LENGTH = 2000;

/** A box over the page, with whatever is behind it dimmed and out of reach. */
function Dialog(props: { testID: string; title: string; children: React.ReactNode }) {
  return (
    <View style={styles.veil} testID={props.testID}>
      <View style={styles.box} accessibilityRole="alert">
        <Text style={styles.title} accessibilityRole="header">
          {props.title}
        </Text>
        {props.children}
      </View>
    </View>
  );
}

function Button(props: {
  testID: string;
  label: string;
  kind: "plain" | "main" | "danger";
  accent: string;
  disabled?: boolean;
  onPress(): void;
}) {
  const fill =
    props.kind === "plain"
      ? styles.plain
      : { backgroundColor: props.kind === "danger" ? theme.dangerInk : props.accent };
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled ?? false }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [styles.button, fill, (pressed || props.disabled) && styles.pressed]}
    >
      <Text style={[styles.buttonText, props.kind === "plain" && styles.plainText]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/**
 * Asks once before something that can't be undone: leaving the study, declining to take part, or
 * finishing a round. The way back out is the first button, and the plain one. The other is red
 * unless `danger` is false, for something that's part of the study rather than a way out of it.
 */
export function ConfirmDialog(props: {
  testID: string;
  title: string;
  text: string;
  note?: string;
  stay: string;
  go: string;
  danger?: boolean;
  /** Stops the confirming button from being pressed, as when the connection is down. */
  disabled?: boolean;
  accent: string;
  onStay(): void;
  onGo(): void;
}) {
  return (
    <Dialog testID={props.testID} title={props.title}>
      <Text style={styles.text}>{props.text}</Text>
      {props.note && <Text style={styles.note}>{props.note}</Text>}
      <View style={styles.buttons}>
        <Button
          testID={`${props.testID}-stay`}
          label={props.stay}
          kind="plain"
          accent={props.accent}
          onPress={props.onStay}
        />
        <Button
          testID={`${props.testID}-confirm`}
          label={props.go}
          kind={props.danger === false ? "main" : "danger"}
          disabled={props.disabled}
          accent={props.accent}
          onPress={props.onGo}
        />
      </View>
    </Dialog>
  );
}

/**
 * A place to say what went wrong. Sending it ends nothing, and nobody else taking part sees it.
 * `sent` is true once the server has it.
 */
export function ReportDialog(props: {
  accent: string;
  sent: boolean;
  onSend(text: string): void;
  onClose(): void;
}) {
  const [text, setText] = useState("");
  if (props.sent) {
    return (
      <Dialog testID="report-dialog" title="Report a problem">
        <Text style={styles.text} testID="report-sent">
          Sent. Thank you.
        </Text>
        <View style={styles.buttons}>
          <Button
            testID="report-close"
            label="Close"
            kind="main"
            accent={props.accent}
            onPress={props.onClose}
          />
        </View>
      </Dialog>
    );
  }
  return (
    <Dialog testID="report-dialog" title="Report a problem">
      <Text style={styles.text} nativeID="report-label">
        What went wrong? The researchers will read this. It doesn't end the study, and nobody else
        taking part will see it.
      </Text>
      <TextInput
        testID="report-text"
        accessibilityLabelledBy="report-label"
        style={styles.input}
        multiline
        numberOfLines={5}
        maxLength={MAX_REPORT_LENGTH}
        value={text}
        onChangeText={setText}
      />
      <View style={styles.buttons}>
        <Button
          testID="report-cancel"
          label="Cancel"
          kind="plain"
          accent={props.accent}
          onPress={props.onClose}
        />
        <Button
          testID="report-send"
          label="Send"
          kind="main"
          accent={props.accent}
          disabled={text.trim() === ""}
          onPress={() => props.onSend(text.trim())}
        />
      </View>
    </Dialog>
  );
}

/**
 * Asks once before "Report your partner", which ends the chat for both. `confirm` is the study's
 * own words under the title. The box is optional, so the report goes in one press. The app closes
 * this once the server has kept the report and moved the seat on.
 */
export function ReportPartnerDialog(props: {
  confirm: string;
  accent: string;
  disabled?: boolean;
  onSend(text: string): void;
  onClose(): void;
}) {
  const [text, setText] = useState("");
  return (
    <Dialog testID="report-partner-confirm" title="Report your partner?">
      <Text style={styles.text}>{props.confirm}</Text>
      <Text style={styles.text} nativeID="report-partner-label">
        Tell the researchers what happened (optional). Your partner won't see this.
      </Text>
      <TextInput
        testID="report-text"
        accessibilityLabelledBy="report-partner-label"
        style={styles.input}
        multiline
        numberOfLines={5}
        maxLength={MAX_REPORT_LENGTH}
        value={text}
        onChangeText={setText}
      />
      <View style={styles.buttons}>
        <Button
          testID="report-cancel"
          label="Cancel"
          kind="plain"
          accent={props.accent}
          onPress={props.onClose}
        />
        <Button
          testID="report-end-chat"
          label="Report and end the chat"
          kind="danger"
          disabled={props.disabled}
          accent={props.accent}
          onPress={() => props.onSend(text.trim())}
        />
      </View>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  veil: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 10,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    backgroundColor: "rgba(24, 33, 43, 0.45)",
  },
  box: {
    width: "100%",
    maxWidth: 500,
    padding: 28,
    gap: 16,
    backgroundColor: theme.surface,
    borderRadius: theme.radius,
  },
  title: { fontSize: 21, fontWeight: "600", color: theme.ink },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
  note: { fontSize: 15, lineHeight: 23, color: theme.muted },
  input: {
    minHeight: 130,
    padding: 12,
    fontSize: 16,
    lineHeight: 23,
    color: theme.ink,
    borderWidth: 1,
    borderColor: theme.field,
    borderRadius: 10,
    textAlignVertical: "top",
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 10 },
  button: { minHeight: 46, paddingHorizontal: 22, borderRadius: 23, justifyContent: "center" },
  plain: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.field },
  pressed: { opacity: 0.6 },
  buttonText: { fontSize: 16, fontWeight: "600", color: theme.onAccent },
  plainText: { color: theme.ink },
});
