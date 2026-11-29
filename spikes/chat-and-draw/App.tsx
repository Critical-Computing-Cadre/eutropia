import { StatusBar } from "expo-status-bar";
import { useCallback, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatPane } from "./src/ChatPane";
import { DrawingPanel } from "./src/DrawingPanel";
import { addLag, type Lag, LagMeter, noLag } from "./src/LagMeter";
import { clear, type Drawing, empty, undo } from "./src/strokes.ts";
import { useChat } from "./src/useChat.ts";

/** At this width or more, the map and the chat sit side by side. Narrower, they're two tabs. */
const WIDE = 900;

interface Session {
  serverUrl: string;
  world: string;
  seat: string;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        {session ? <Room session={session} /> : <Start onStart={setSession} />}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Start({ onStart }: { onStart(session: Session): void }) {
  const [serverUrl, setServerUrl] = useState(
    process.env.EXPO_PUBLIC_SERVER_URL ?? "ws://localhost:3100",
  );
  const [world, setWorld] = useState("test");
  const [seat, setSeat] = useState("a");
  return (
    <View style={styles.start}>
      <Text style={styles.title}>Throwaway build 1</Text>
      <Text style={styles.label}>Server</Text>
      <TextInput
        style={styles.field}
        value={serverUrl}
        onChangeText={setServerUrl}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Text style={styles.label}>World (the same on both devices)</Text>
      <TextInput style={styles.field} value={world} onChangeText={setWorld} autoCapitalize="none" />
      <Text style={styles.label}>Seat (a on one device, b on the other)</Text>
      <TextInput style={styles.field} value={seat} onChangeText={setSeat} autoCapitalize="none" />
      <Pressable
        style={styles.button}
        accessibilityRole="button"
        onPress={() =>
          onStart({ serverUrl: serverUrl.trim(), world: world.trim(), seat: seat.trim() })
        }
      >
        <Text style={styles.buttonText}>Join</Text>
      </Pressable>
    </View>
  );
}

function Room({ session }: { session: Session }) {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE;
  const [tab, setTab] = useState<"chat" | "map">("chat");
  // Both are kept here, above the tabs, so switching tabs or turning the phone loses nothing.
  const chat = useChat(session.serverUrl, session.world, session.seat);
  const [drawing, setDrawing] = useState<Drawing>(empty);
  const [lag, setLag] = useState<Lag>(noLag);
  const pending = useRef<number[]>([]);

  // Lag is reported while the panel draws. Saving it right then would draw again, so it waits.
  const onLag = useCallback((ms: number) => {
    pending.current.push(ms);
    if (pending.current.length === 1) {
      setTimeout(() => {
        const batch = pending.current;
        pending.current = [];
        setLag((current) => batch.reduce(addLag, current));
      }, 250);
    }
  }, []);

  const map = (
    <View style={styles.map}>
      <View style={styles.bar}>
        <Text style={styles.barTitle}>Your Map</Text>
        <View style={styles.barButtons}>
          <Pressable style={styles.small} onPress={() => setDrawing(undo)}>
            <Text>Undo</Text>
          </Pressable>
          <Pressable
            style={styles.small}
            onPress={() => {
              setDrawing(clear);
              setLag(noLag);
            }}
          >
            <Text>Clear</Text>
          </Pressable>
        </View>
      </View>
      <View style={styles.panel}>
        <DrawingPanel drawing={drawing} onChange={setDrawing} onLag={onLag} />
        <LagMeter lag={lag} />
      </View>
    </View>
  );
  const conversation = (
    <ChatPane messages={chat.messages} connected={chat.connected} onSend={chat.send} />
  );

  if (wide) {
    return (
      <View style={styles.sideBySide}>
        <View style={styles.left}>{map}</View>
        <View style={styles.right}>{conversation}</View>
      </View>
    );
  }
  return (
    <View style={styles.screen}>
      <View style={styles.tabs}>
        {(["chat", "map"] as const).map((name) => (
          <Pressable
            key={name}
            style={[styles.tab, tab === name && styles.tabOn]}
            onPress={() => setTab(name)}
            accessibilityRole="tab"
          >
            <Text style={styles.tabText}>{name === "chat" ? "Chat" : "Map"}</Text>
          </Pressable>
        ))}
      </View>
      {tab === "chat" ? conversation : map}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f3f6f9" },
  start: { flex: 1, padding: 24, gap: 8, maxWidth: 480, width: "100%", alignSelf: "center" },
  title: { fontSize: 22, fontWeight: "700", marginBottom: 12 },
  label: { fontSize: 14, color: "#445" },
  field: {
    borderWidth: 1,
    borderColor: "#99a",
    borderRadius: 8,
    padding: 10,
    fontSize: 16,
    backgroundColor: "#ffffff",
  },
  button: {
    marginTop: 16,
    backgroundColor: "#2f3f3a",
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
  },
  buttonText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
  sideBySide: { flex: 1, flexDirection: "row", gap: 16, padding: 16 },
  left: { flex: 2 },
  right: { flex: 1, minWidth: 320, borderRadius: 8, overflow: "hidden" },
  map: { flex: 1, backgroundColor: "#ffffff" },
  bar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 10,
  },
  barTitle: { fontSize: 16, fontWeight: "700" },
  barButtons: { flexDirection: "row", gap: 8 },
  small: {
    borderWidth: 1,
    borderColor: "#bbb",
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  panel: { flex: 1, margin: 10 },
  tabs: { flexDirection: "row", backgroundColor: "#ffffff" },
  tab: { flex: 1, padding: 12, alignItems: "center", borderBottomWidth: 3, borderColor: "#ffffff" },
  tabOn: { borderColor: "#2f3f3a" },
  tabText: { fontSize: 16, fontWeight: "600" },
});
