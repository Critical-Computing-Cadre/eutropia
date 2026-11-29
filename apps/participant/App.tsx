import { delayMs } from "@moshi/core";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, Text } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { serverUrl } from "./src/config";

export default function App() {
  // Proves a workspace package compiles into the app. The chat screen replaces this.
  const fromCore = delayMs({ kind: "fixed", ms: 1500 }, "");
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        <Text style={styles.text}>Core says {fromCore}</Text>
        <Text style={styles.small}>Server: {serverUrl()}</Text>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#ffffff" },
  text: { fontSize: 20, color: "#1f2a30" },
  small: { fontSize: 12, color: "#667", marginTop: 8 },
});
