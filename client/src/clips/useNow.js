import { useEffect, useState } from "react";

// The current time, refreshed every `everyMs`, so "5 min ago" keeps up
// while a list stays on screen.
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
