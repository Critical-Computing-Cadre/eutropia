import { StatusBar } from "expo-status-bar";
import { StyleSheet, Text } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatScreen } from "./src/ChatScreen";
import { type Session, useSession } from "./src/useSession";

/** What to say when there's no chat to show. One plain sentence each. */
function noticeFor(session: Exclude<Session, { status: "in" }>): string {
  switch (session.status) {
    case "loading":
      return "Loading…";
    case "no-link":
      return "This page needs a link from the study.";
    case "refused":
      return "This link doesn't work. Check it and try again.";
    case "unreachable":
      return "Can't reach the study right now. Check your connection and reload.";
  }
}

export default function App() {
  const session = useSession();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        {session.status === "in" ? (
          <ChatScreen session={session.session} role={session.role} title={session.title} />
        ) : (
          <Text style={styles.notice} testID="notice">
            {noticeFor(session)}
          </Text>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#ffffff" },
  notice: {
    fontSize: 17,
    color: "#1f2a30",
    textAlign: "center",
    marginTop: 80,
    paddingHorizontal: 24,
  },
});
