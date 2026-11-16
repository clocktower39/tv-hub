import React, { useEffect, useRef } from "react";
import { sourceChannel, sourceLabel } from "./sources";
import { useLiveSource } from "./useLiveSource";
import "./MultiView.css";

const WAITING = {
  connecting: "Connecting…",
  stalled: "No picture. Retrying…",
  gone: "This source was removed",
};

function Tile({ source, label, onPick }) {
  const videoRef = useRef(null);
  const { stream, status, detail } = useLiveSource(source);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || video.srcObject === stream) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => {});
  }, [stream]);

  let message = null;
  if (status === "waiting") message = "Waiting for a phone";
  else if (status === "error") message = detail || (sourceChannel(source) ? "Connection failed" : "No picture. Retrying…");
  else if (status !== "live") message = WAITING[status] ?? null;

  return (
    <button
      type="button"
      className="mv-tile"
      onClick={() => onPick(source)}
      aria-label={`Show ${label} on its own`}
    >
      <video
        ref={videoRef}
        className={`mv-tile__video${status === "live" ? "" : " mv-tile__video--hidden"}`}
        autoPlay
        muted
        playsInline
      />
      {message && <span className="mv-tile__message">{message}</span>}
      <span className={`mv-tile__label${status === "live" ? " mv-tile__label--live" : ""}`}>
        {label}
      </span>
    </button>
  );
}

// Two to four live sources side by side. Live only: delay and replay belong
// to the single view. Clicking a tile shows it on its own.
function MultiView({ tiles, cameras, onPick }) {
  return (
    <div className={`mv-grid mv-grid--${tiles.length}`}>
      {tiles.map((source) => (
        <Tile
          key={source}
          source={source}
          label={sourceLabel(source, cameras)}
          onPick={onPick}
        />
      ))}
    </div>
  );
}

export default MultiView;
