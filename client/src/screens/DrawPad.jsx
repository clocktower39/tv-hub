import React, { useRef, useState } from "react";
import { Button, Dialog, IconButton } from "@mui/material";
import { CloseRounded, DeleteOutlineRounded, UndoRounded } from "@mui/icons-material";
import {
  DRAW_COLORS,
  MAX_POINTS,
  strokePath,
  withStroke,
  withoutLastLine,
} from "../watch/drawState";

// How often an unfinished stroke is sent, so the TV follows the finger.
const SEND_EVERY_MS = 90;
// Points closer together than this (as a share of the picture) are skipped.
const MIN_STEP = 0.004;

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// Draw on a still of what the TV is showing; every stroke appears on the TV.
// `snapshot` is { image (data URL), width, height } from the TV.
function DrawPad({ snapshot, send, onClose }) {
  const [strokes, setStrokes] = useState([]);
  const [color, setColor] = useState(DRAW_COLORS[0]);
  const padRef = useRef(null);
  const drawingRef = useRef(null); // the stroke under the finger
  const lastSentRef = useRef(0);
  const { width, height } = snapshot;

  const pointAt = (event) => {
    const box = padRef.current.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    ];
  };

  const publish = (stroke, force) => {
    const now = performance.now();
    if (!force && now - lastSentRef.current < SEND_EVERY_MS) return;
    lastSentRef.current = now;
    send("draw", { action: "stroke", stroke });
  };

  const update = (stroke) => {
    drawingRef.current = stroke;
    // The same list, kept the same way, as the TV has.
    setStrokes((current) => withStroke(current, stroke));
  };

  const onPointerDown = (event) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const id = newId();
    // (The group ties the parts of one long line together, for Undo.)
    const stroke = { id, group: id, color, points: [pointAt(event)] };
    update(stroke);
    publish(stroke, true);
  };

  const onPointerMove = (event) => {
    const stroke = drawingRef.current;
    if (!stroke) return;
    const point = pointAt(event);
    const [lastX, lastY] = stroke.points[stroke.points.length - 1];
    if (Math.hypot(point[0] - lastX, point[1] - lastY) < MIN_STEP) return;
    const next = { ...stroke, points: [...stroke.points, point] };
    update(next);
    if (next.points.length < MAX_POINTS) {
      publish(next, false);
      return;
    }
    // As long as a stroke may be: the line carries on as a new stroke from
    // here, so the TV keeps following it.
    publish(next, true);
    update({ id: newId(), group: stroke.group, color: stroke.color, points: [point] });
  };

  const finish = () => {
    const stroke = drawingRef.current;
    drawingRef.current = null;
    if (stroke) publish(stroke, true);
  };

  const undo = () => {
    setStrokes(withoutLastLine);
    send("draw", { action: "undo" });
  };

  const clear = () => {
    setStrokes([]);
    send("draw", { action: "clear" });
  };

  const thickness = Math.max(width, height) / 130;

  return (
    <Dialog open fullScreen onClose={onClose} className="sc-draw">
      <div className="sc-draw__bar">
        <strong>Draw on the TV</strong>
        <IconButton aria-label="Close drawing" onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </div>
      <div className="sc-draw__stage">
        <svg
          ref={padRef}
          className="sc-draw__pad"
          viewBox={`0 0 ${width} ${height}`}
          style={{ aspectRatio: `${width} / ${height}` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finish}
          onPointerCancel={finish}
          role="img"
          aria-label="Still picture from the TV. Drag to draw on it."
        >
          <image href={snapshot.image} width={width} height={height} />
          {strokes.map((stroke) => (
            <g key={stroke.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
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
      </div>
      <div className="sc-draw__tools">
        <div className="sc-draw__colors" role="radiogroup" aria-label="Colour">
          {DRAW_COLORS.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={value === color}
              aria-label={`Colour ${value}`}
              className={`sc-draw__color${value === color ? " sc-draw__color--on" : ""}`}
              style={{ background: value }}
              onClick={() => setColor(value)}
            />
          ))}
        </div>
        <Button startIcon={<UndoRounded />} onClick={undo} disabled={strokes.length === 0}>
          Undo
        </Button>
        <Button
          startIcon={<DeleteOutlineRounded />}
          onClick={clear}
          disabled={strokes.length === 0}
        >
          Clear
        </Button>
      </div>
      <p className="sc-draw__hint">
        The TV is paused on this picture. The drawing goes away when it plays
        again.
      </p>
    </Dialog>
  );
}

export default DrawPad;
