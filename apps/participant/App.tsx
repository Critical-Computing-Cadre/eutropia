import type { Texts } from "@eutropia/core";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatScreen } from "./src/ChatScreen";
import { ChatsScreen } from "./src/ChatsScreen";
import { CheckScreen } from "./src/CheckScreen";
import { nextTry } from "./src/check";
import { ConfirmDialog, ReportDialog, ReportPartnerDialog } from "./src/Dialogs";
import { HeldScreen } from "./src/HeldScreen";
import { LobbyScreen } from "./src/LobbyScreen";
import { MapPanel } from "./src/MapPanel";
import { ChatList } from "./src/messenger/ChatList";
import { GroupChat } from "./src/messenger/GroupChat";
import { noticeText, reportLabel, reportsPartner } from "./src/notice";
import { EndScreen, LinkScreen, PageScreen, WaitingScreen, WithdrawScreen } from "./src/PageScreen";
import { QuestionsScreen } from "./src/QuestionsScreen";
import { ScoreScreen } from "./src/ScoreScreen";
import { Shell, useSecondsLeft } from "./src/Shell";
import { TellingScreen } from "./src/TellingScreen";
import { TextsProvider, useTexts } from "./src/texts";
import { applyLook, theme } from "./src/theme";
import { type Session, useSession } from "./src/useSession";
import { type Chat, useSocket } from "./src/useSocket";

/** What to say when there's no study to show. One plain sentence each. */
function noticeFor(session: Exclude<Session, { status: "in" }>, texts: Texts): string {
  switch (session.status) {
    case "loading":
      return texts.loading;
    case "no-link":
      return texts.noLink;
    case "refused":
      return texts.linkRefused;
    case "closed":
      return texts.studyClosed;
    case "no-id":
      return session.source === "link" ? texts.noLinkId : texts.noProlificId;
    case "not-eligible":
      return session.source === "link" ? texts.notEligibleLink : texts.notEligible;
    case "unreachable":
      return texts.unreachable;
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
function useFoundTitle(kind: string | undefined, found: string): void {
  const was = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = was.current;
    was.current = kind;
    if (Platform.OS !== "web" || before !== "lobby" || kind === "lobby" || kind === "end") return;
    if (!document.hidden) return;
    const title = document.title;
    document.title = found;
    const restore = () => {
      if (document.hidden) return;
      document.title = title;
      document.removeEventListener("visibilitychange", restore);
    };
    document.addEventListener("visibilitychange", restore);
  }, [kind, found]);
}

/**
 * One person's session. The app's words are the ones the server sent for this seat's language,
 * for every screen inside.
 */
function Study(props: { session: Extract<Session, { status: "in" }> }) {
  const chat = useSocket(props.session.session);
  return (
    <TextsProvider texts={chat.texts}>
      <Stages session={props.session} chat={chat} />
    </TextsProvider>
  );
}

/** Draws whatever stage the server says this person is on. */
function Stages(props: { session: Extract<Session, { status: "in" }>; chat: Chat }) {
  const { session, chat } = props;
  const texts = useTexts();
  const { flow } = chat;
  const view = flow?.view;
  const left = useSecondsLeft(flow);
  const [open, setOpen] = useState<Open>(null);
  // The round whose Finish is being confirmed. Once that round is over the question is gone.
  const [finishing, setFinishing] = useState<string | null>(null);
  const window = useWindowDimensions();
  const sideBySide = window.width >= theme.sideBySide;
  useFoundTitle(view?.kind, texts.partnerFoundTitle);

  // The study's look: its template's colours, light or dark (ADR 38).
  useEffect(() => applyLook(session.template, session.theme), [session.template, session.theme]);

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

  // A scripted round and its chat list, in the Messenger look, draw their own header.
  const messenger =
    session.template === "messenger" &&
    (view?.kind === "chats" || (view?.kind === "activity" && !!view.group && !view.task));
  const report = () => {
    chat.clearReported();
    setOpen(reportsPartner(chat, view) ? "report-partner" : "report");
  };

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
        title={texts.leaveTitle}
        text={texts.leaveText}
        note={texts.leaveNote}
        stay={texts.stay}
        go={texts.leaveStudy}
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
        title={texts.finishTitle}
        text={texts.finishText}
        stay={texts.keepDrawing}
        go={texts.finish}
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
        title={texts.areYouSure}
        text={texts.declineText}
        stay={texts.goBack}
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
        title={texts.areYouSure}
        text={view.confirm}
        stay={texts.goBack}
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
      bare={messenger}
      flow={flow}
      connected={chat.connected}
      failed={chat.failed}
      reportLabel={reportLabel(chat, view, texts)}
      notice={flow ? noticeText(flow.notice, chat.texts) : null}
      onReport={report}
      onLeave={() => setOpen("leave")}
      over={box}
    >
      {!view && (
        <Text style={styles.notice} testID="notice">
          {texts.loading}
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
      {view?.kind === "chats" && messenger && (
        <ChatList
          view={view}
          accent={session.accent}
          reportLabel={reportLabel(chat, view, texts)}
          onOpen={() => chat.openChat(view.key)}
          onTap={(key) => chat.tapChat(view.key, key)}
          onReport={report}
          onLeave={() => setOpen("leave")}
        />
      )}
      {view?.kind === "activity" && messenger && (
        <GroupChat
          chat={chat}
          view={view}
          accent={session.accent}
          open={left === null || left > 0}
          reportLabel={reportLabel(chat, view, texts)}
          onReport={report}
          onLeave={() => setOpen("leave")}
        />
      )}
      {view?.kind === "chats" && !messenger && (
        <ChatsScreen view={view} accent={session.accent} onOpen={() => chat.openChat(view.key)} />
      )}
      {view?.kind === "activity" && !view.task && !messenger && (
        <ChatScreen
          chat={chat}
          stage={view.key}
          accent={session.accent}
          open={left === null || left > 0}
          group={view.group}
          quick={view.quick}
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
  // Before a session there's no language yet, so these are the English defaults.
  const texts = useTexts();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        {session.status === "in" ? (
          <Study session={session} />
        ) : (
          <Text style={styles.notice} testID={NOTICE_IDS[session.status] ?? "notice"}>
            {noticeFor(session, texts)}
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
