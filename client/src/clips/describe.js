// How a clip is described in lists: its size, its age and one line of
// details.
import { formatTime } from "../lib/format";

const MB = 1024 * 1024;

// 3_400_000 -> "3.2 MB", 2_500_000_000 -> "2.3 GB"
export function formatBytes(bytes) {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
  if (bytes >= 10 * MB) return `${Math.round(bytes / MB)} MB`;
  if (bytes >= MB / 10) return `${(bytes / MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// "just now", "12 min ago", "3 h ago", "yesterday", then the date.
export function formatAge(createdAt, now = Date.now()) {
  const minutes = Math.floor((now - createdAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return "yesterday";
  return new Date(createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// "Mat 1 · 12 min ago · 0:16 · 15 MB"
export const clipDetails = (clip, now) =>
  [
    clip.source,
    formatAge(clip.createdAt, now),
    clip.seconds ? formatTime(clip.seconds) : null,
    formatBytes(clip.bytes),
  ]
    .filter(Boolean)
    .join(" · ");
