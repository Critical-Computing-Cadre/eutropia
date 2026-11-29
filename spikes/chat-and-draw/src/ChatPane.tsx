import { useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatMessage } from "./useChat.ts";

export function ChatPane(props: {
  messages: ChatMessage[];
  connected: boolean;
  onSend(text: string): void;
}) {
  const [draft, setDraft] = useState("");
  const keyboard = useKeyboardHeight();
  // Newest first, for a list drawn upside down. That keeps it at the newest message.
  const newestFirst = useMemo(() => [...props.messages].reverse(), [props.messages]);

  function submit() {
    const text = draft.trim();
    if (!text) return;
    props.onSend(text);
    setDraft("");
  }

  return (
    // Makes room for the keyboard by hand. The app draws edge to edge, so the keyboard slides
    // over it, and React Native's KeyboardAvoidingView came up short on a Samsung phone.
    <View style={[styles.pane, { paddingBottom: keyboard }]}>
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
    </View>
  );
}

/** How much of the pane the keyboard covers, in points. Always 0 in a browser. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  // The screen already keeps clear of the bar at the bottom. An iPhone's keyboard height includes
  // that bar, so it comes off. Android reports the height above its bar already.
  const insets = useSafeAreaInsets();
  const bottom = Platform.OS === "ios" ? insets.bottom : 0;
  useEffect(() => {
    const showing = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hiding = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const shown = Keyboard.addListener(showing, (event) => setHeight(event.endCoordinates.height));
    const hidden = Keyboard.addListener(hiding, () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return Math.max(0, height - bottom);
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
