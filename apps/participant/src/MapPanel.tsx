import type { MapView, Point, Stroke } from "@eutropia/tasks";
import { useRef, useState } from "react";
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import Svg, { Circle, Path, Polygon, Polyline, Text as SvgText } from "react-native-svg";
import { linesOf, thin, toPoint } from "./drawing";
import { theme } from "./theme";

/** The map is drawn in a square of this many units a side, whatever its size on screen. */
const UNITS = 100;

/** The task beside the chat in a round, as the server describes it to this seat. */
export interface MapTask {
  kind: "map";
  map: MapView;
  canDraw: boolean;
  canFinish: boolean;
}

/** Points as the `points` of an SVG polyline, in map units. */
function polyline(points: Point[]): string {
  return points.map(([x, y]) => `${x * UNITS},${y * UNITS}`).join(" ");
}

/**
 * On the web, a drag on the map draws rather than selecting text or scrolling the page. These
 * are web styles, which React Native's types don't know.
 */
const webDrawing = (Platform.OS === "web" ? { touchAction: "none", userSelect: "none" } : {}) as
  | ViewStyle
  | Record<string, never>;

/**
 * The map in a round. The giver's shows the route, start and finish; the follower's shows the
 * landmarks and the start, and what they've drawn. Everyone sees the landmarks the server sends
 * their role, as labelled points.
 *
 * Someone who can draw draws with the mouse or a finger. Each line goes to the server when the
 * pointer lifts. `open` is false once the round's time is up or the connection is down: then
 * nothing more can be drawn, and nothing drawn is lost.
 */
export function MapPanel(props: {
  task: MapTask;
  strokes: Stroke[];
  onStroke(stroke: Stroke): void;
  onFinish(): void;
  accent: string;
  open: boolean;
  style?: ViewStyle;
}) {
  const { task, open } = props;
  const { map } = task;
  const [area, setArea] = useState({ width: 0, height: 0 });
  // The map is square, so a percent of its width is the same distance either way.
  const side = Math.max(0, Math.min(area.width, area.height));
  // The line being drawn, while the pointer is down.
  const [drawing, setDrawing] = useState<Point[] | null>(null);
  const points = useRef<Point[]>([]);
  const lines = linesOf(props.strokes);
  const canDraw = task.canDraw && open;

  function at(event: GestureResponderEvent): Point {
    return toPoint(event.nativeEvent.locationX, event.nativeEvent.locationY, side, side);
  }

  function begin(event: GestureResponderEvent) {
    points.current = [at(event)];
    setDrawing(points.current);
  }

  function move(event: GestureResponderEvent) {
    if (points.current.length === 0) return;
    points.current = [...points.current, at(event)];
    setDrawing(points.current);
  }

  function end() {
    const line = thin(points.current);
    points.current = [];
    setDrawing(null);
    // A tap leaves no line worth keeping.
    if (line.length >= 2 && canDraw) props.onStroke({ kind: "line", points: line });
  }

  const drawer = canDraw
    ? {
        onStartShouldSetResponder: () => true,
        onMoveShouldSetResponder: () => true,
        onResponderTerminationRequest: () => false,
        onResponderGrant: begin,
        onResponderMove: move,
        onResponderRelease: end,
        onResponderTerminate: end,
      }
    : {};

  return (
    <View style={[styles.panel, props.style]} testID="map-panel">
      <View
        style={styles.area}
        onLayout={(event: LayoutChangeEvent) => {
          const { width, height } = event.nativeEvent.layout;
          setArea({ width: width - 32, height: height - 32 });
        }}
      >
        {side > 0 && (
          <View
            style={[styles.map, { width: side, height: side }, canDraw && webDrawing]}
            accessibilityLabel={task.canDraw ? "Your map. Draw the route here." : "Your map"}
            {...drawer}
          >
            <Svg width={side} height={side} viewBox={`0 0 ${UNITS} ${UNITS}`} pointerEvents="none">
              {map.route && (
                <Polyline
                  testID="map-route"
                  points={polyline(map.route)}
                  fill="none"
                  stroke={props.accent}
                  strokeWidth={0.9}
                  strokeDasharray="2 1.2"
                  strokeLinejoin="round"
                />
              )}
              {map.landmarks.map((landmark) => {
                const [x, y] = landmark.at;
                // Near the right edge, the name goes to the left of its point.
                const right = x > 0.7;
                return (
                  <Landmark
                    key={`${landmark.name}-${x}-${y}`}
                    name={landmark.name}
                    x={x * UNITS}
                    y={y * UNITS}
                    right={right}
                  />
                );
              })}
              <Path
                d={`M${map.start[0] * UNITS - 2},${map.start[1] * UNITS + 2} l2,-4 l2,4 z`}
                fill={theme.online}
              />
              <Label
                x={map.start[0] * UNITS}
                y={Math.min(map.start[1] * UNITS + 6, UNITS - 1)}
                fill={theme.online}
                anchor="middle"
                text="start"
              />
              {map.finish && (
                <>
                  <Polygon
                    points={star(map.finish[0] * UNITS, map.finish[1] * UNITS)}
                    fill={FINISH}
                  />
                  <Label
                    x={map.finish[0] * UNITS}
                    y={Math.max(map.finish[1] * UNITS - 4, 3)}
                    fill={FINISH}
                    anchor="middle"
                    text="finish"
                  />
                </>
              )}
              {lines.map((line, index) => (
                <Polyline
                  // Lines only come and go at the end, so their place is their identity.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above.
                  key={index}
                  testID="map-line"
                  points={polyline(line)}
                  fill="none"
                  stroke={FINISH}
                  strokeWidth={0.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
              {drawing && drawing.length > 1 && (
                <Polyline
                  points={polyline(drawing)}
                  fill="none"
                  stroke={FINISH}
                  strokeWidth={0.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </Svg>
          </View>
        )}
      </View>
      <View style={styles.tools}>
        <Text style={styles.hint}>
          {task.canDraw
            ? "Draw the route your partner describes."
            : "Describe the route to your partner. They can't see it."}
        </Text>
        {task.canDraw && (
          <>
            <Tool
              testID="undo-button"
              label="Undo"
              disabled={!canDraw || lines.length === 0}
              onPress={() => props.onStroke({ kind: "undo" })}
            />
            <Tool
              testID="clear-button"
              label="Clear"
              disabled={!canDraw || lines.length === 0}
              onPress={() => props.onStroke({ kind: "clear" })}
            />
          </>
        )}
        {task.canFinish && (
          <Tool
            testID="finish-button"
            label="Finish"
            accent={props.accent}
            disabled={!open}
            onPress={props.onFinish}
          />
        )}
      </View>
    </View>
  );
}

/** The colour of the finish and of the follower's drawing. */
const FINISH = "#B4530A";
const LANDMARK = "#6A7A3A";
/** The same plain face as the rest of the screen, not the browser's serif default for SVG. */
const LABEL_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** A five-pointed star around a point, in map units, as an SVG polygon's points. */
function star(cx: number, cy: number, radius = 2.6): string {
  return Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 === 0 ? radius : radius * 0.45;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    return `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`;
  }).join(" ");
}

/** Words on the map, in map units. */
function Label(props: {
  x: number;
  y: number;
  fill: string;
  anchor: "start" | "middle" | "end";
  text: string;
}) {
  return (
    <SvgText
      x={props.x}
      y={props.y}
      fontSize={3.2}
      fontFamily={LABEL_FONT}
      fill={props.fill}
      textAnchor={props.anchor}
    >
      {props.text}
    </SvgText>
  );
}

function Landmark(props: { name: string; x: number; y: number; right: boolean }) {
  return (
    <>
      <Circle cx={props.x} cy={props.y} r={1.4} fill={LANDMARK} />
      <Label
        x={props.right ? props.x - 2 : props.x + 2}
        y={props.y - 1.6}
        fill={theme.ink}
        anchor={props.right ? "end" : "start"}
        text={props.name}
      />
    </>
  );
}

/** A button under the map. `accent` makes it the main one. */
function Tool(props: {
  testID: string;
  label: string;
  accent?: string;
  disabled: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.tool,
        props.accent ? { backgroundColor: props.accent, borderColor: props.accent } : null,
        (pressed || props.disabled) && styles.toolDim,
      ]}
    >
      <Text style={[styles.toolText, props.accent ? styles.toolTextMain : null]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: theme.surface },
  area: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  map: {
    backgroundColor: "#FBFAF6",
    borderWidth: 1,
    borderColor: theme.line,
    borderRadius: 8,
    overflow: "hidden",
  },
  tools: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: theme.line,
  },
  hint: { flex: 1, minWidth: 160, fontSize: 14, color: theme.muted },
  tool: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.field,
    backgroundColor: theme.surface,
    justifyContent: "center",
  },
  toolDim: { opacity: 0.5 },
  toolText: { fontSize: 15, fontWeight: "600", color: theme.ink },
  toolTextMain: { color: theme.onAccent },
});
