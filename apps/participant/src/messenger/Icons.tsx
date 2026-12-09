import Svg, { Circle, Path, Rect } from "react-native-svg";

/** Our own icons, drawn as outlines in the given colour (Messenger template design §2). */
type Props = { colour: string; size?: number };

const line = (colour: string) => ({
  fill: "none",
  stroke: colour,
  strokeWidth: 1.8,
  strokeLinejoin: "round" as const,
  strokeLinecap: "round" as const,
});

export function VideoIcon({ colour, size = 22 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={2} y={6} width={13} height={12} rx={2} {...line(colour)} />
      <Path d="M15 10l6-3v10l-6-3z" {...line(colour)} />
    </Svg>
  );
}

export function PhoneIcon({ colour, size = 22 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2z"
        {...line(colour)}
      />
    </Svg>
  );
}

export function BackIcon({ colour, size = 22 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M19 12H5M11 6l-6 6 6 6" {...line(colour)} />
    </Svg>
  );
}

export function MoreIcon({ colour, size = 22 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {[5, 12, 19].map((y) => (
        <Circle key={y} cx={12} cy={y} r={1.6} fill={colour} />
      ))}
    </Svg>
  );
}

export function SendIcon({ colour, size = 20 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M4 12l16-8-6 16-2.5-6.5z" fill={colour} />
    </Svg>
  );
}

export function DownIcon({ colour, size = 20 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M6 9l6 6 6-6" {...line(colour)} />
    </Svg>
  );
}

export function SearchIcon({ colour, size = 16 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={11} cy={11} r={6} {...line(colour)} />
      <Path d="M20 20l-4.5-4.5" {...line(colour)} />
    </Svg>
  );
}

export function ForwardIcon({ colour, size = 16 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M14 5l7 7-7 7M21 12H9a6 6 0 0 0-6 6" {...line(colour)} />
    </Svg>
  );
}

/** One tick, or two overlapping: sent, and delivered or read. */
export function TicksIcon({ colour, two }: { colour: string; two: boolean }) {
  return (
    <Svg width={two ? 18 : 12} height={12} viewBox={two ? "0 0 18 12" : "0 0 12 12"}>
      <Path d="M1 6.5l3 3 7-7.5" {...line(colour)} strokeWidth={1.6} />
      {two && <Path d="M7 9.5l7-7.5" {...line(colour)} strokeWidth={1.6} />}
    </Svg>
  );
}

export function CloseIcon({ colour, size = 20 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M6 6l12 12M18 6L6 18" {...line(colour)} />
    </Svg>
  );
}

export function ReplyIcon({ colour, size = 18 }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M10 5L3 12l7 7M3 12h12a6 6 0 0 1 6 6" {...line(colour)} />
    </Svg>
  );
}
