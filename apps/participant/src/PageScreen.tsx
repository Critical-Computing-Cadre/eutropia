import type { FlowView } from "@eutropia/core";
import { Linking, Platform, StyleSheet, Text } from "react-native";
import { Blocks } from "./Blocks";
import { fillReturn, returnAddress } from "./flow";
import { Card, MainButton } from "./Shell";
import { theme } from "./theme";

type Of<K extends FlowView["kind"]> = Extract<FlowView, { kind: K }>;

/** A page of text and one button. */
export function PageScreen(props: { view: Of<"page">; accent: string; onContinue(): void }) {
  return (
    <Card testID="stage-page">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      <MainButton label={props.view.button} accent={props.accent} onPress={props.onContinue} />
    </Card>
  );
}

/** Shown while the other seats of the world haven't arrived at the activity yet. */
export function WaitingScreen() {
  return (
    <Card testID="stage-waiting">
      <Text style={styles.heading} accessibilityRole="header">
        Waiting for your partner
      </Text>
      <Text style={styles.text}>
        You'll both start at the same moment. Keep this page open. The chat begins by itself.
      </Text>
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
    if (Platform.OS === "web") window.location.assign(url);
    else void Linking.openURL(url);
  }
  return (
    <Card testID="stage-link">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
      <MainButton label={props.view.button} accent={props.accent} onPress={open} />
    </Card>
  );
}

export function EndScreen(props: { view: Of<"end">; accent: string }) {
  return (
    <Card testID="stage-end">
      <Blocks blocks={props.view.blocks} accent={props.accent} />
    </Card>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 24, fontWeight: "600", color: theme.ink },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
});
