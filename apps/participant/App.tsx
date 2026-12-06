import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatScreen } from "./src/ChatScreen";
import { CheckScreen } from "./src/CheckScreen";
import { nextTry } from "./src/check";
import { ConfirmDialog, ReportDialog, ReportPartnerDialog } from "./src/Dialogs";
import { HeldScreen } from "./src/HeldScreen";
import { LobbyScreen } from "./src/LobbyScreen";
import { MapPanel } from "./src/MapPanel";
import { noticeText, reportLabel } from "./src/notice";
import { EndScreen, LinkScreen, PageScreen, WaitingScreen, WithdrawScreen } from "./src/PageScreen";
import { QuestionsScreen } from "./src/QuestionsScreen";
import { ScoreScreen } from "./src/ScoreScreen";
import { Shell, useSecondsLeft } from "./src/Shell";
import { TellingScreen } from "./src/TellingScreen";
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

/** Which box is open over the page, if any. */
type Open = "leave" | "report" | "report-partner" | "decline" | "withdraw" | null;

/**
 * People wait for a partner in another tab. When one is found, the tab's title says so until
 * they look. On the web only: a phone app has no tab.
 */
function useFoundTitle(kind: string | undefined): void {
  const was = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = was.current;
    was.current = kind;
    if (Platform.OS !== "web" || before !== "lobby" || kind === "lobby" || kind === "end") return;
    if (!document.hidden) return;
    const title = document.title;
    document.title = "Partner found";
    const restore = () => {
      if (document.hidden) return;
      document.title = title;
      document.removeEventListener("visibilitychange", restore);
    };
    document.addEventListener("visibilitychange", restore);
  }, [kind]);
}

/** One person's session: draws whatever stage the server says they're on. */
function Study(props: { session: Extract<Session, { status: "in" }> }) {
  const { session } = props;
  const chat = useSocket(session.session);
  const { flow } = chat;
  const view = flow?.view;
  const left = useSecondsLeft(flow);
  const [open, setOpen] = useState<Open>(null);
  // The round whose Finish is being confirmed. Once that round is over the question is gone.
  const [finishing, setFinishing] = useState<string | null>(null);
  const window = useWindowDimensions();
  const sideBySide = window.width >= theme.sideBySide;
  useFoundTitle(view?.kind);

  // Opened by a survey's last page: move on from the link that led there. Once is enough.
  const returned = useRef(false);
  useEffect(() => {
    if (returned.current || view?.kind !== "link" || view.key !== session.back) return;
    returned.current = true;
    chat.continueFrom(view.key);
  }, [view, session.back, chat.continueFrom]);

  // The report of a partner ends the chat. Once the server has kept it, or once the chat has
  // ended some other way, there's nothing left to ask.
  const inChat = view?.kind === "activity";
  useEffect(() => {
    if (open === "report-partner" && (chat.reported || !inChat)) setOpen(null);
  }, [open, chat.reported, inChat]);

  // Once their part is over there's nothing left to confirm.
  const over = view?.kind === "end";
  const box =
    open === "report-partner" && inChat ? (
      <ReportPartnerDialog
        confirm={chat.texts.reportConfirm}
        accent={session.accent}
        disabled={!chat.connected}
        onSend={chat.report}
        onClose={() => setOpen(null)}
      />
    ) : open === "report" ? (
      <ReportDialog
        accent={session.accent}
        sent={chat.reported}
        onSend={chat.report}
        onClose={() => setOpen(null)}
      />
    ) : open === "leave" && !over ? (
      <ConfirmDialog
        testID="leave-dialog"
        title="Leave the study?"
        text="You won't be able to come back. If you have a partner, the study may end for them too."
        note="If something isn't working, you can report a problem and stay."
        stay="Stay"
        go="Leave the study"
        accent={session.accent}
        onStay={() => setOpen(null)}
        onGo={() => {
          setOpen(null);
          chat.leave();
        }}
      />
    ) : finishing !== null && view?.kind === "activity" && view.key === finishing ? (
      <ConfirmDialog
        testID="finish-dialog"
        title="Finish this round?"
        text="Your drawing will be scored as it is now. The round ends for both of you."
        stay="Keep drawing"
        go="Finish"
        danger={false}
        disabled={!chat.connected}
        accent={session.accent}
        onStay={() => setFinishing(null)}
        onGo={() => {
          setFinishing(null);
          chat.finish(view.key);
        }}
      />
    ) : open === "decline" && view?.kind === "page" && view.decline ? (
      <ConfirmDialog
        testID="decline-dialog"
        title="Are you sure?"
        text="This ends the study for you, and you won't be able to take part in it later."
        stay="Go back"
        go={view.decline}
        accent={session.accent}
        onStay={() => setOpen(null)}
        onGo={() => {
          setOpen(null);
          chat.decline(view.key);
        }}
      />
    ) : open === "withdraw" && view?.kind === "withdraw" ? (
      <ConfirmDialog
        testID="withdraw-dialog"
        title="Are you sure?"
        text={view.confirm}
        stay="Go back"
        go={view.withdraw}
        accent={session.accent}
        onStay={() => setOpen(null)}
        onGo={() => {
          setOpen(null);
          chat.withdraw(view.key);
        }}
      />
    ) : null;

  return (
    <Shell
      title={session.title}
      flow={flow}
      connected={chat.connected}
      failed={chat.failed}
      reportLabel={reportLabel(chat, view)}
      notice={flow ? noticeText(flow.notice, chat.texts) : null}
      onReport={() => {
        chat.clearReported();
        setOpen(reportLabel(chat, view) === "Report your partner" ? "report-partner" : "report");
      }}
      onLeave={() => setOpen("leave")}
      over={box}
    >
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
          onDecline={() => setOpen("decline")}
        />
      )}
      {view?.kind === "withdraw" && (
        <WithdrawScreen
          view={view}
          accent={session.accent}
          onKeep={() => chat.continueFrom(view.key)}
          onWithdraw={() => setOpen("withdraw")}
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
      {view?.kind === "lobby" && flow && (
        <LobbyScreen view={view} flow={flow} accent={session.accent} />
      )}
      {view?.kind === "told" && (
        <TellingScreen
          view={view}
          accent={session.accent}
          onStart={() => chat.continueFrom(view.key)}
          onLeave={() => setOpen("leave")}
        />
      )}
      {view?.kind === "waiting" && <WaitingScreen />}
      {view?.kind === "activity" && !view.task && (
        <ChatScreen
          chat={chat}
          stage={view.key}
          accent={session.accent}
          open={left === null || left > 0}
        />
      )}
      {view?.kind === "activity" && view.task && (
        <View style={[styles.round, !sideBySide && styles.stacked]}>
          <MapPanel
            task={view.task}
            // Only a seat that draws is ever sent a drawing, and only this round's is shown.
            strokes={
              view.task.canDraw && chat.strokes?.stage === view.key ? chat.strokes.items : []
            }
            onStroke={(stroke) => chat.sendStroke(view.key, stroke)}
            onFinish={() => setFinishing(view.key)}
            accent={session.accent}
            open={chat.connected && (left === null || left > 0)}
            style={
              sideBySide
                ? styles.mapBeside
                : { height: Math.max(260, Math.min(window.width, window.height * 0.5)) }
            }
          />
          <ChatScreen
            chat={chat}
            stage={view.key}
            accent={session.accent}
            open={left === null || left > 0}
            side={sideBySide}
          />
        </View>
      )}
      {view?.kind === "check" && flow && (
        <CheckScreen
          // Each try starts with nothing chosen.
          key={`${view.key}:${nextTry(view)}`}
          view={view}
          accent={session.accent}
          connected={chat.connected}
          failed={chat.failed}
          receivedAt={flow.receivedAt}
          onTry={(option, tryNumber) => chat.tryCheck(view.key, option, tryNumber)}
          onContinue={() => chat.continueFrom(view.key)}
        />
      )}
      {view?.kind === "score" && (
        <ScoreScreen
          view={view}
          accent={session.accent}
          onContinue={() => chat.continueFrom(view.key)}
        />
      )}
      {view?.kind === "link" && (
        <LinkScreen
          view={view}
          accent={session.accent}
          address={session.address}
          onOpen={() => chat.noteOpened(view.key)}
        />
      )}
      {view?.kind === "held" && (
        <HeldScreen
          view={view}
          accent={session.accent}
          onContinue={() => chat.continueFrom(view.key)}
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
  round: { flex: 1, width: "100%", flexDirection: "row" },
  stacked: { flexDirection: "column" },
  mapBeside: { flex: 1, borderRightWidth: 1, borderRightColor: theme.line },
  screen: { flex: 1, backgroundColor: theme.surface },
  notice: {
    fontSize: 17,
    color: theme.ink,
    textAlign: "center",
    marginTop: 80,
    paddingHorizontal: 24,
  },
});
