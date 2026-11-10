import { useSyncExternalStore } from "react";

// What this phone is broadcasting, for parts of the app outside the
// Broadcast page: the nav bar marks the tab, and the floating mini preview
// (with picture-in-picture) shows the camera while you use another tab.
//
// { live, stream, label, stop } — `stop` ends the broadcast.
const IDLE = { live: false, stream: null, label: "", stop: null };
let state = IDLE;
const listeners = new Set();

export function publishBroadcast(next) {
  const merged = next ? { ...state, ...next } : IDLE;
  if (
    merged.live === state.live &&
    merged.stream === state.stream &&
    merged.label === state.label &&
    merged.stop === state.stop
  ) {
    return;
  }
  state = merged.live ? merged : IDLE;
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBroadcast() {
  return useSyncExternalStore(subscribe, () => state);
}

export const useBroadcastLive = () => useBroadcast().live;
