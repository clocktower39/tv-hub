// Time formatting shared by the TV, the phone remote and the recorder.

const pad = (value) => String(value).padStart(2, "0");

// 75 -> "1:15"
export function formatTime(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// Watch delay: 0 -> "Off", 10 -> "10s", 120 -> "2 min", 75 -> "1:15".
export function formatDelay(seconds) {
  if (!seconds) return "Off";
  if (seconds < 60) return `${seconds}s`;
  return seconds % 60 ? formatTime(seconds) : `${seconds / 60} min`;
}

// A length in milliseconds: "4:05", or "1:02:09" past an hour.
export function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours
    ? `${hours}:${pad(minutes)}:${pad(total % 60)}`
    : `${minutes}:${pad(total % 60)}`;
}
