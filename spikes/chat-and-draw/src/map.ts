/** A stand-in for a study's map: a few named places, as fractions of the panel. */
export interface Landmark {
  name: string;
  x: number;
  y: number;
}

export const landmarks: Landmark[] = [
  { name: "Lighthouse", x: 0.22, y: 0.22 },
  { name: "Fence", x: 0.7, y: 0.3 },
  { name: "Well", x: 0.33, y: 0.68 },
  { name: "Windmill", x: 0.8, y: 0.82 },
];

export const start = { name: "START", x: 0.33, y: 0.12 };

export const colors = {
  paper: "#fdfcf8",
  edge: "#9aa89a",
  ink: "#2f3f3a",
  line: "#c8553d",
};
