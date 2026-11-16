import { useEffect, useState } from "react";
import { useServer } from "../context/ServerContext";

const REFRESH_MS = 5_000;

// The server's /api/health snapshot, refreshed every few seconds while the
// page is on screen (a phone in a pocket shouldn't keep asking the Pi).
// { data, error }: data is the last good snapshot (kept when a later
// refresh fails), error is true while the server can't be reached.
export function useHealth() {
  const { apiBase } = useServer();
  const [health, setHealth] = useState({ data: null, error: false });

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(`${apiBase}/api/health`, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json();
        if (!cancelled) setHealth({ data, error: false });
      } catch {
        if (!cancelled) setHealth((current) => ({ data: current.data, error: true }));
      }
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", load);
    };
  }, [apiBase]);

  return health;
}
