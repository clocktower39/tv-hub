import React from "react";
import { strokePath } from "./drawState";

// The strokes drawn from a phone, over the picture. The SVG is the size of
// the picture itself (its viewBox) and is fitted the same way the video is
// (centred, whole picture visible), so the strokes sit on what was drawn on.
function Telestrator({ strokes, width, height }) {
  if (strokes.length === 0 || !width || !height) return null;
  const thickness = Math.max(width, height) / 160;
  return (
    <svg
      className="watch-draw"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {strokes.map((stroke) => (
        <g key={stroke.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {/* A dark edge keeps the line visible on any background. */}
          <path
            d={strokePath(stroke.points, width, height)}
            stroke="rgba(0,0,0,0.55)"
            strokeWidth={thickness * 1.9}
          />
          <path
            d={strokePath(stroke.points, width, height)}
            stroke={stroke.color}
            strokeWidth={thickness}
          />
        </g>
      ))}
    </svg>
  );
}

export default Telestrator;
