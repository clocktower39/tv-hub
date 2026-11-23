// The timer and scoreboard a TV shows over its picture. The TV owns this
// state (and keeps it across reloads); phones change it with "overlay"
// commands from the Screens page.
//
//   timer: { mode: "off" | "down" | "up", seconds (countdown length),
//            running, startedAt (ms, while running), elapsedMs (banked) }
//   score: { on, left: { name, points }, right: { name, points } }

const STORAGE_KEY = "watch.overlay";
export const MAX_TIMER_SECONDS = 60 * 60;
// A cheer routine.
export const DEFAULT_TIMER_SECONDS = 150;
const MAX_POINTS = 999;

const initial = () => ({
  timer: { mode: "off", seconds: DEFAULT_TIMER_SECONDS, running: false, startedAt: 0, elapsedMs: 0 },
  score: {
    on: false,
    left: { name: "Home", points: 0 },
    right: { name: "Away", points: 0 },
  },
});

const cleanName = (value, fallback) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 16) : fallback;
const cleanPoints = (value) =>
  Math.max(0, Math.min(MAX_POINTS, Math.round(Number(value)) || 0));

export function loadOverlay() {
  const state = initial();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved?.timer && ["off", "down", "up"].includes(saved.timer.mode)) {
      const startedAt = Number(saved.timer.startedAt) || 0;
      // A timer that was running keeps running through a reload.
      const running =
        saved.timer.running === true && startedAt > 0 && startedAt <= Date.now();
      state.timer = {
        mode: saved.timer.mode,
        seconds: clampSeconds(saved.timer.seconds),
        running,
        startedAt: running ? startedAt : 0,
        elapsedMs: Math.max(0, Number(saved.timer.elapsedMs) || 0),
      };
    }
    if (saved?.score) {
      state.score = {
        on: Boolean(saved.score.on),
        left: {
          name: cleanName(saved.score.left?.name, "Home"),
          points: cleanPoints(saved.score.left?.points),
        },
        right: {
          name: cleanName(saved.score.right?.name, "Away"),
          points: cleanPoints(saved.score.right?.points),
        },
      };
    }
  } catch {
    // Start fresh.
  }
  return state;
}

export function saveOverlay(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // It just won't survive a reload.
  }
}

function clampSeconds(value) {
  const seconds = Math.round(Number(value));
  if (!Number.isFinite(seconds)) return DEFAULT_TIMER_SECONDS;
  return Math.max(5, Math.min(MAX_TIMER_SECONDS, seconds));
}

// Milliseconds the timer has run, capped at its length for a countdown.
export function elapsedMs(timer, now) {
  const total = timer.elapsedMs + (timer.running ? now - timer.startedAt : 0);
  return timer.mode === "down" ? Math.min(total, timer.seconds * 1000) : total;
}

// What the clock face shows, in whole seconds, and whether a countdown has
// run out.
export function timerReading(timer, now) {
  const elapsed = elapsedMs(timer, now);
  if (timer.mode === "down") {
    const left = Math.max(0, timer.seconds * 1000 - elapsed);
    return { seconds: Math.ceil(left / 1000), done: left === 0 };
  }
  return { seconds: Math.floor(elapsed / 1000), done: false };
}

const bank = (timer, now) => ({
  ...timer,
  running: false,
  startedAt: 0,
  elapsedMs: elapsedMs(timer, now),
});

// Applies one command from a phone: { action, ... }. Unknown or malformed
// commands leave the state alone.
export function applyOverlayCommand(state, command, now = Date.now()) {
  if (!command || typeof command !== "object") return state;
  const { timer, score } = state;
  switch (command.action) {
    case "timerMode": {
      if (!["off", "down", "up"].includes(command.mode)) return state;
      return {
        ...state,
        timer: { ...timer, mode: command.mode, running: false, startedAt: 0, elapsedMs: 0 },
      };
    }
    case "timerSeconds":
      return {
        ...state,
        timer: {
          ...timer,
          seconds: clampSeconds(command.seconds),
          running: false,
          startedAt: 0,
          elapsedMs: 0,
        },
      };
    case "timerStart": {
      if (timer.mode === "off" || timer.running) return state;
      // Starting a finished countdown starts it over.
      const done = timerReading(timer, now).done;
      return {
        ...state,
        timer: { ...timer, running: true, startedAt: now, elapsedMs: done ? 0 : timer.elapsedMs },
      };
    }
    case "timerPause":
      return timer.running ? { ...state, timer: bank(timer, now) } : state;
    case "timerReset":
      return { ...state, timer: { ...timer, running: false, startedAt: 0, elapsedMs: 0 } };
    case "scoreOn":
      return { ...state, score: { ...score, on: Boolean(command.on) } };
    case "scoreName": {
      if (command.side !== "left" && command.side !== "right") return state;
      const side = score[command.side];
      return {
        ...state,
        score: { ...score, [command.side]: { ...side, name: cleanName(command.name, side.name) } },
      };
    }
    case "scoreAdd": {
      if (command.side !== "left" && command.side !== "right") return state;
      const side = score[command.side];
      const delta = Math.max(-100, Math.min(100, Math.round(Number(command.delta)) || 0));
      return {
        ...state,
        score: { ...score, [command.side]: { ...side, points: cleanPoints(side.points + delta) } },
      };
    }
    case "scoreReset":
      return {
        ...state,
        score: {
          ...score,
          left: { ...score.left, points: 0 },
          right: { ...score.right, points: 0 },
        },
      };
    default:
      return state;
  }
}

// The overlay as phones see it (no clock times: phones' clocks differ from
// the TV's, so the TV reports the reading itself).
export function overlaySummary(state, now) {
  const reading = timerReading(state.timer, now);
  return {
    timer: {
      mode: state.timer.mode,
      seconds: state.timer.seconds,
      running: state.timer.running && !reading.done,
      reading: reading.seconds,
      done: reading.done,
    },
    score: state.score,
  };
}

export function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
