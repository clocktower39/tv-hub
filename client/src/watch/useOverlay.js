import { useCallback, useEffect, useState } from "react";
import {
  applyOverlayCommand,
  loadOverlay,
  overlaySummary,
  saveOverlay,
  timerReading,
} from "./overlayState";

// The TV's timer and scoreboard: { overlay, now, summary, command }.
// `now` ticks a few times a second while the timer runs, so the clock face
// and the summary sent to phones keep moving.
export function useOverlay() {
  const [overlay, setOverlay] = useState(loadOverlay);
  const [now, setNow] = useState(() => Date.now());
  const { timer } = overlay;

  const command = useCallback((value) => {
    setNow(Date.now());
    setOverlay((current) => {
      const next = applyOverlayCommand(current, value);
      if (next !== current) saveOverlay(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!timer.running) return undefined;
    const id = setInterval(() => {
      const time = Date.now();
      setNow(time);
      // A countdown that has run out stops by itself.
      if (timerReading(timer, time).done) command({ action: "timerPause" });
    }, 200);
    return () => clearInterval(id);
  }, [timer, command]);

  return { overlay, now, summary: overlaySummary(overlay, now), command };
}
