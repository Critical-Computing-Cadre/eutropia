import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import { StyleSheet, Text } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatScreen } from "./src/ChatScreen";
import { EndScreen, LinkScreen, PageScreen, WaitingScreen } from "./src/PageScreen";
import { QuestionsScreen } from "./src/QuestionsScreen";
import { Shell, useSecondsLeft } from "./src/Shell";
import { theme } from "./src/theme";
import { type Session, useSession } from "./src/useSession";
import { useSocket } from "./src/useSocket";

/** What to say when there's no study to show. One plain sentence each. */
function noticeFor(session: Exclude<Session, { status: "in" }>): string {
  switch (session.status) {
    case "loading":
      return "Loading…";
    case "no-link":
      return "This page needs a link from the study.";
    case "refused":
      return "This link doesn't work. Check it and try again.";
    case "closed":
      return "This study isn't taking new people right now.";
    case "no-id":
      return "Please open this study from Prolific.";
    case "not-eligible":
      return "You can't take part in this study. Please return your submission on Prolific.";
    case "unreachable":
      return "Can't reach the study right now. Check your connection and reload.";
  }
}

/** The notices a test looks for by name. */
const NOTICE_IDS: Partial<Record<Session["status"], string>> = {
  closed: "study-closed",
  "no-id": "study-no-id",
  "not-eligible": "study-not-eligible",
};

/** One seat's session: draws whatever stage the server says the seat is on. */
function Study(props: { session: Extract<Session, { status: "in" }> }) {
  const { session } = props;
  const chat = useSocket(session.session, session.seat);
  const { flow } = chat;
  const view = flow?.view;
  const left = useSecondsLeft(flow);

  // Opened by a survey's last page: move on from the link that led there. Once is enough.
  const returned = useRef(false);
  useEffect(() => {
    if (returned.current || view?.kind !== "link" || view.key !== session.back) return;
    returned.current = true;
    chat.continueFrom(view.key);
  }, [view, session.back, chat.continueFrom]);

  return (
    <Shell title={session.title} flow={flow} connected={chat.connected} failed={chat.failed}>
      {!view && (
        <Text style={styles.notice} testID="notice">
          Loading…
        </Text>
      )}
      {view?.kind === "page" && (
        <PageScreen
          view={view}
          accent={session.accent}
          onContinue={() => chat.continueFrom(view.key)}
          onDecline={() => chat.decline(view.key)}
        />
      )}
      {view?.kind === "questions" && (
        <QuestionsScreen
          // A new stage of questions starts with nothing filled in.
          key={view.key}
          view={view}
          accent={session.accent}
          refused={chat.refused}
          onSubmit={(values) => chat.submitAnswers(view.key, values)}
        />
      )}
      {view?.kind === "waiting" && <WaitingScreen />}
      {view?.kind === "activity" && (
        <ChatScreen chat={chat} accent={session.accent} open={left === null || left > 0} />
      )}
      {view?.kind === "link" && (
        <LinkScreen
          view={view}
          accent={session.accent}
          address={session.address}
          onOpen={() => chat.noteOpened(view.key)}
        />
      )}
      {view?.kind === "end" && <EndScreen view={view} accent={session.accent} />}
    </Shell>
  );
}

export default function App() {
  const session = useSession();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        {session.status === "in" ? (
          <Study session={session} />
        ) : (
          <Text style={styles.notice} testID={NOTICE_IDS[session.status] ?? "notice"}>
            {noticeFor(session)}
          </Text>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.surface },
  notice: {
    fontSize: 17,
    color: theme.ink,
    textAlign: "center",
    marginTop: 80,
    paddingHorizontal: 24,
  },
});
