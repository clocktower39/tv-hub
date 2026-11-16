// Names for the things a TV can show, as used by multi-view tiles and the
// phone's pickers: "ch:<channel id>" (a phone broadcast), "picam" (the Pi's
// camera module) or "net:<camera id>" (a network camera).
import { isChannel } from "../webrtc";
import { netCameraId } from "../cameras/api";
import { channelLabel } from "../hooks/useChannels";

export const MAX_TILES = 4;

export const channelSource = (id) => `ch:${id}`;
export const sourceChannel = (key) =>
  typeof key === "string" && key.startsWith("ch:") && isChannel(key.slice(3))
    ? key.slice(3)
    : null;

export const isSourceKey = (key) =>
  key === "picam" || Boolean(sourceChannel(key)) || Boolean(netCameraId(key));

// A short name for a tile's corner and the pickers.
export function sourceLabel(key, cameras) {
  const channel = sourceChannel(key);
  if (channel) return channelLabel(channel);
  if (key === "picam") return "Pi camera";
  const camera = cameras?.find((entry) => entry.id === netCameraId(key));
  return camera?.name ?? "Camera";
}

// A saved list of tiles, cleaned up: known kinds only, no repeats, at most
// MAX_TILES.
export function cleanTiles(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isSourceKey))].slice(0, MAX_TILES);
}
