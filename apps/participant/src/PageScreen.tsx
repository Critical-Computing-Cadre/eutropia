import type { FlowView } from "@eutropia/core";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Blocks } from "./Blocks";
import { fillReturn, returnAddress } from "./flow";
import { Card, MainButton } from "./Shell";
import { useTexts } from "./texts";
import { theme } from "./theme";

type Of<K extends FlowView["kind"]> = Extract<FlowView, { kind: K }>;

/** Goes to an address in this tab on the web, and hands it to the phone anywhere else. */
function goTo(url: string): void {
  if (Platform.OS === "web") window.location.assign(url);
  else void Linking.openURL(url);
}

/**
 * A page of text and one button. A page can have a second, quieter button for saying no, as a
 * consent page does: it ends the session.
 */
export function PageScreen(props: {
  view: Of<"page">;
  accent: string;
  onContinue(): void;
  onDecline(): void;
}) {
  return (
    <Card testID="stage-page">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      {/* The way on is on the right, where it is on every page. The way out is quieter. */}
      <View style={styles.buttons}>
        {props.view.decline !== null ? (
          <Pressable
            testID="decline"
            accessibilityRole="button"
            onPress={props.onDecline}
            style={({ pressed }) => [styles.quiet, pressed && styles.pressed]}
          >
            <Text style={styles.quietText}>{props.view.decline}</Text>
          </Pressable>
        ) : (
          <View />
        )}
        <MainButton label={props.view.button} accent={props.accent} onPress={props.onContinue} />
      </View>
    </Card>
  );
}

/**
 * The study's page about withdrawing, and two buttons of the same weight, so neither choice is
 * the one the page leans to. Withdrawing asks first, in a dialog.
 */
export function WithdrawScreen(props: {
  view: Of<"withdraw">;
  accent: string;
  onKeep(): void;
  onWithdraw(): void;
}) {
  return (
    <Card testID="stage-withdraw">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      <View style={styles.buttons}>
        <MainButton
          testID="withdraw-button"
          label={props.view.withdraw}
          accent={props.accent}
          onPress={props.onWithdraw}
        />
        <MainButton
          testID="keep-button"
          label={props.view.keep}
          accent={props.accent}
          onPress={props.onKeep}
        />
      </View>
    </Card>
  );
}

/** Shown while the other seats of the world haven't arrived at the activity yet. */
export function WaitingScreen() {
  const texts = useTexts();
  return (
    <Card testID="stage-waiting">
      <Text style={styles.heading} accessibilityRole="header">
        {texts.waitingTitle}
      </Text>
      <Text style={styles.text}>{texts.waitingText}</Text>
    </Card>
  );
}

/**
 * Sends someone out to a survey. The survey gets the address that brings them back to this seat,
 * and the app moves on when it's opened with that address.
 */
export function LinkScreen(props: {
  view: Of<"link">;
  accent: string;
  /** The address the app was opened with. */
  address: string | null;
  onOpen(): void;
}) {
  function open() {
    props.onOpen();
    const back = props.address ? returnAddress(props.address, props.view.key) : "";
    const url = fillReturn(props.view.url, back);
    // In a browser the survey takes over this tab, and its last page brings the tab back.
    goTo(url);
  }
  return (
    <Card testID="stage-link">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      <MainButton label={props.view.button} accent={props.accent} onPress={open} />
    </Card>
  );
}

/**
 * The last thing someone sees. If their session ended with a completion code, it's shown here
 * with the button that hands it to Prolific. A panel's study has a Continue button to its return
 * link instead, and no code. The code is on the page as well as in the button,
 * so someone whose browser blocks the trip back can still copy it.
 */
export function EndScreen(props: { view: Of<"end">; accent: string }) {
  const texts = useTexts();
  const { completion, returnSubmission } = props.view;
  return (
    <Card testID="stage-end">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      {completion?.code && (
        <View style={styles.completion}>
          <Text style={styles.label}>{texts.completionCode}</Text>
          <Text style={styles.code} testID="completion-code" selectable>
            {completion.code}
          </Text>
          <MainButton
            testID="completion-link"
            label={texts.returnToProlific}
            accent={props.accent}
            onPress={() => goTo(completion.url)}
          />
        </View>
      )}
      {completion && !completion.code && (
        // A panel's return link (ADR 40): no code, only the way back.
        <View style={styles.completion}>
          <MainButton
            testID="completion-link"
            label={texts.continueToPanel}
            accent={props.accent}
            onPress={() => goTo(completion.url)}
          />
        </View>
      )}
      {returnSubmission && (
        <Text style={styles.text} testID="return-submission">
          {texts.returnSubmission}
        </Text>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  quiet: { paddingVertical: 10, paddingHorizontal: 4 },
  quietText: { fontSize: 16, color: theme.muted, textDecorationLine: "underline" },
  pressed: { opacity: 0.6 },
  completion: { gap: 10, alignItems: "flex-start" },
  label: { fontSize: 14, fontWeight: "600", color: theme.muted },
  code: {
    fontSize: 22,
    fontWeight: "600",
    letterSpacing: 2,
    color: theme.ink,
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  heading: { fontSize: 24, fontWeight: "600", color: theme.ink },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
});
