import { useMemo, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ChatMessage } from "./useChat.ts";

export function ChatPane(props: {
  messages: ChatMessage[];
  connected: boolean;
  onSend(text: string): void;
}) {
  const [draft, setDraft] = useState("");
  // Newest first, for a list drawn upside down. That keeps it at the newest message.
  const newestFirst = useMemo(() => [...props.messages].reverse(), [props.messages]);

  function submit() {
    const text = draft.trim();
    if (!text) return;
    props.onSend(text);
    setDraft("");
  }

  return (
    <KeyboardAvoidingView
      style={styles.pane}
      // Keeps the message box above the keyboard on an iPhone. Android resizes the window itself.
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={Platform.OS === "ios" ? 96 : 0}
    >
      <Text style={styles.status}>{props.connected ? "Connected" : "Reconnecting…"}</Text>
      <FlatList
        inverted
        data={newestFirst}
        keyExtractor={(message) => message.id}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (
          <View style={[styles.bubble, item.mine ? styles.mine : styles.theirs]}>
            <Text style={styles.text}>{item.text}</Text>
          </View>
        )}
      />
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Enter your message"
          onSubmitEditing={submit}
          submitBehavior="submit"
          returnKeyType="send"
        />
        <Pressable style={styles.send} onPress={submit} accessibilityRole="button">
          <Text style={styles.sendText}>Send</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  pane: { flex: 1, backgroundColor: "#ffffff" },
  status: { textAlign: "center", color: "#667", paddingVertical: 6, fontSize: 12 },
  list: { padding: 12, gap: 8 },
  bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 14 },
  mine: { alignSelf: "flex-end", backgroundColor: "#c6e2ff" },
  theirs: { alignSelf: "flex-start", backgroundColor: "#eeeeee" },
  text: { fontSize: 16, color: "#1f2a30" },
  composer: {
    flexDirection: "row",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
    borderTopColor: "#dde",
  },
  input: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: "#222",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontSize: 16,
  },
  send: {
    backgroundColor: "#4caf50",
    borderRadius: 20,
    paddingHorizontal: 18,
    justifyContent: "center",
  },
  sendText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
});
