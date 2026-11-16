import React from "react";
import { formatClock, timerReading } from "./overlayState";

// The timer (top centre) and scoreboard (bottom centre) over the picture.
function Overlay({ overlay, now, raised }) {
  const { timer, score } = overlay;
  const reading = timerReading(timer, now);
  // The last ten seconds of a countdown turn red.
  const urgent = timer.mode === "down" && !reading.done && reading.seconds <= 10;

  return (
    <>
      {timer.mode !== "off" && (
        <div
          className={`watch-timer${urgent ? " watch-timer--urgent" : ""}${
            reading.done ? " watch-timer--done" : ""
          }${timer.running ? "" : " watch-timer--paused"}`}
          role="timer"
          aria-live="off"
        >
          {reading.done ? "TIME" : formatClock(reading.seconds)}
        </div>
      )}
      {score.on && (
        <div className={`watch-score${raised ? " watch-score--raised" : ""}`}>
          <span className="watch-score__name">{score.left.name}</span>
          <span className="watch-score__points">{score.left.points}</span>
          <span className="watch-score__dash" aria-hidden="true">–</span>
          <span className="watch-score__points">{score.right.points}</span>
          <span className="watch-score__name">{score.right.name}</span>
        </div>
      )}
    </>
  );
}

export default Overlay;
