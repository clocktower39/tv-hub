// Drawing over the TV's picture from a phone (the Screens page's draw pad).
// A stroke is { id, color, points: [[x, y], ...] } with x and y from 0 to 1
// across the picture, so it lands on the same spot whatever the TV's size.

export const DRAW_COLORS = ["#ffd400", "#ff3b30", "#34c8ff", "#ffffff"];
const MAX_STROKES = 60;
// The most points in one stroke; the phone starts a new stroke there.
export const MAX_POINTS = 600;

function cleanStroke(stroke) {
  if (!stroke || typeof stroke.id !== "string" || !Array.isArray(stroke.points)) return null;
  const points = stroke.points
    .slice(0, MAX_POINTS)
    .filter(
      (point) =>
        Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
    )
    .map(([x, y]) => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]);
  if (points.length === 0) return null;
  return {
    id: stroke.id.slice(0, 24),
    color: DRAW_COLORS.includes(stroke.color) ? stroke.color : DRAW_COLORS[0],
    points,
  };
}

// Applies { action: "stroke" | "undo" | "clear", stroke? } to the list of
// strokes. A stroke with an id already in the list replaces it (the phone
// sends a stroke several times while it is being drawn).
export function applyDrawCommand(strokes, command) {
  if (!command || typeof command !== "object") return strokes;
  switch (command.action) {
    case "stroke": {
      const stroke = cleanStroke(command.stroke);
      if (!stroke) return strokes;
      const index = strokes.findIndex((entry) => entry.id === stroke.id);
      if (index >= 0) return strokes.map((entry, i) => (i === index ? stroke : entry));
      return [...strokes, stroke].slice(-MAX_STROKES);
    }
    case "undo":
      return strokes.slice(0, -1);
    case "clear":
      return strokes.length ? [] : strokes;
    default:
      return strokes;
  }
}

// An SVG path through a stroke's points, scaled to a width x height box.
export function strokePath(points, width, height) {
  if (points.length === 1) {
    const [x, y] = points[0];
    // A dot: a line to itself, which round caps turn into a circle.
    return `M${x * width} ${y * height}l0.01 0`;
  }
  return points
    .map(([x, y], index) => `${index ? "L" : "M"}${(x * width).toFixed(1)} ${(y * height).toFixed(1)}`)
    .join("");
}
