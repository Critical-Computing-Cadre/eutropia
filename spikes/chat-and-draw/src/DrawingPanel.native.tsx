/**
 * The drawing panel on a phone: an SVG surface, with React Native's own touch handling.
 *
 * This file and DrawingPanel.web.tsx are the only places that differ between phone and web.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { type GestureResponderEvent, View } from "react-native";
import Svg, { Circle, Path, Rect, Text as SvgText } from "react-native-svg";
import { colors, landmarks, start } from "./map.ts";
import { begin, type Drawing, extend, type Stroke, toFraction } from "./strokes.ts";

export interface DrawingPanelProps {
  drawing: Drawing;
  onChange(next: Drawing): void;
  /** How long it took from a finger moving to its point being drawn, in ms. */
  onLag(ms: number): void;
}

function pathOf(points: Stroke, width: number, height: number): string {
  const first = points[0];
  if (!first) return "";
  const move = `M ${first.x * width} ${first.y * height}`;
  // A single tap is a dot.
  if (points.length === 1) return `${move} l 0.1 0`;
  return `${move} ${points
    .slice(1)
    .map((point) => `L ${point.x * width} ${point.y * height}`)
    .join(" ")}`;
}

export function DrawingPanel({ drawing, onChange, onLag }: DrawingPanelProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const stroke = useRef<{ startedAt: number } | null>(null);
  const inputAt = useRef<number | null>(null);
  // The newest drawing, for touches that arrive before React has drawn the last one.
  const latest = useRef(drawing);
  latest.current = drawing;

  // Runs each time the drawing has been redrawn, which is when the lag can be measured.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the drawing is the trigger
  useLayoutEffect(() => {
    if (inputAt.current !== null) {
      onLag(performance.now() - inputAt.current);
      inputAt.current = null;
    }
  }, [drawing, onLag]);

  function point(event: GestureResponderEvent) {
    const { locationX, locationY } = event.nativeEvent;
    return toFraction(locationX, locationY, size.width, size.height);
  }

  return (
    <View
      style={{ flex: 1, borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.paper }}
      onLayout={(event) => setSize(event.nativeEvent.layout)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      // Keeps the stroke if a parent, such as a scrolling list, asks to take the touch.
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        stroke.current = { startedAt: performance.now() };
        inputAt.current = performance.now();
        const next = begin(latest.current, { ...point(event), t: 0 });
        latest.current = next;
        onChange(next);
      }}
      onResponderMove={(event) => {
        if (!stroke.current) return;
        const now = performance.now();
        inputAt.current ??= now;
        const next = extend(latest.current, { ...point(event), t: now - stroke.current.startedAt });
        latest.current = next;
        onChange(next);
      }}
      onResponderRelease={() => {
        stroke.current = null;
      }}
      onResponderTerminate={() => {
        stroke.current = null;
      }}
    >
      {/* Touches go to the View above, so positions are measured from its corner. */}
      <Svg width={size.width} height={size.height} pointerEvents="none">
        {landmarks.map((place) => (
          <Rect
            key={place.name}
            x={place.x * size.width - 12}
            y={place.y * size.height - 12}
            width={24}
            height={24}
            stroke={colors.ink}
            strokeWidth={1.5}
            fill="none"
          />
        ))}
        {landmarks.map((place) => (
          <SvgText
            key={`${place.name}-label`}
            x={place.x * size.width}
            y={place.y * size.height + 32}
            fontSize={14}
            fill={colors.ink}
            textAnchor="middle"
          >
            {place.name}
          </SvgText>
        ))}
        <Circle cx={start.x * size.width} cy={start.y * size.height} r={5} fill={colors.ink} />
        <SvgText
          x={start.x * size.width}
          y={start.y * size.height - 12}
          fontSize={14}
          fill={colors.ink}
          textAnchor="middle"
        >
          {start.name}
        </SvgText>
        {drawing.strokes.map((points, index) => (
          <Path
            // Strokes are only added at the end or removed from it, so the position is a stable key.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={index}
            d={pathOf(points, size.width, size.height)}
            stroke={colors.line}
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        ))}
      </Svg>
    </View>
  );
}
