import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { useServer } from "../context/ServerContext";
import { channelRoom, getIceServers } from "../webrtc";
import { netCameraId } from "../cameras/api";
import { startNetCameraStream } from "../cameras/netCameraStream";
import { piCameraURL, startPiCameraStream } from "../picam/piCameraStream";
import { sourceChannel } from "./sources";

// Watches one phone channel: joins its room and answers the phone's offer.
// The same handshake as the Watch page's main player, without replay.
// Returns a stop function.
function watchChannel({ socketURL, apiBase, channel, onStream, onStatus }) {
  let peer = null;
  let broadcasterId = null;
  let pending = [];
  const socket = io(socketURL, { transports: ["websocket"] });

  const closePeer = () => {
    peer?.close();
    peer = null;
    broadcasterId = null;
    pending = [];
    onStream(null);
  };

  socket.on("connect", () => {
    socket.emit("webrtc:join", { roomId: channelRoom(channel), role: "watcher" });
    onStatus("waiting");
  });
  socket.on("disconnect", () => {
    closePeer();
    onStatus("connecting");
  });
  socket.on("webrtc:broadcaster-left", () => {
    closePeer();
    onStatus("waiting");
  });
  socket.on("webrtc:offer", async ({ sdp, fromId }) => {
    closePeer();
    broadcasterId = fromId;
    const iceServers = await getIceServers(apiBase);
    // A newer offer took over while the relay details loaded.
    if (broadcasterId !== fromId || peer) return;
    const next = new RTCPeerConnection({ iceServers });
    peer = next;
    next.ontrack = ({ streams }) => onStream(streams[0]);
    next.onicecandidate = ({ candidate }) => {
      if (candidate) socket.emit("webrtc:ice", { targetId: fromId, candidate });
    };
    next.onconnectionstatechange = () => {
      if (peer !== next) return;
      if (next.connectionState === "connected") onStatus("live");
      if (next.connectionState === "failed") onStatus("error");
    };
    try {
      await next.setRemoteDescription(sdp);
      for (const candidate of pending) await next.addIceCandidate(candidate);
      pending = [];
      await next.setLocalDescription(await next.createAnswer());
      socket.emit("webrtc:answer", { targetId: fromId, sdp: next.localDescription });
    } catch {
      if (peer === next) onStatus("error");
    }
  });
  socket.on("webrtc:ice", async ({ candidate, fromId }) => {
    if (!candidate || fromId !== broadcasterId) return;
    if (!peer || !peer.remoteDescription) {
      pending.push(candidate);
      return;
    }
    await peer.addIceCandidate(candidate).catch(() => {});
  });

  return () => {
    closePeer();
    socket.disconnect();
  };
}

// The live picture for one source key (see sources.js), for a tile.
// Returns { stream, status, detail }; status is "connecting" | "waiting"
// (no phone on that channel) | "live" | "stalled" | "error" | "gone".
export function useLiveSource(key) {
  const { socketURL, apiBase } = useServer();
  const [state, setState] = useState({ stream: null, status: "connecting", detail: null });

  useEffect(() => {
    let active = true;
    const set = (patch) => {
      if (active) setState((current) => ({ ...current, ...patch }));
    };
    const reset = setTimeout(
      () => set({ stream: null, status: "connecting", detail: null }),
      0
    );

    const channel = sourceChannel(key);
    let stop;
    if (channel) {
      stop = watchChannel({
        socketURL,
        apiBase,
        channel,
        onStream: (stream) => set({ stream }),
        onStatus: (status) => set({ status, detail: null }),
      });
    } else {
      const onStatus = (next, detail) => {
        if (next === "live") set({ stream: camera.stream, status: "live", detail: null });
        else if (next === "unavailable") set({ stream: null, status: "gone" });
        else if (next === "error") set({ status: "error", detail: detail || null });
        else if (next === "stalled") set({ status: "stalled" });
        else set({ status: "connecting" });
      };
      // Tiles are small: the camera's small stream is plenty, and lighter.
      const camera =
        key === "picam"
          ? startPiCameraStream(piCameraURL(apiBase), { onStatus })
          : startNetCameraStream(apiBase, netCameraId(key), { onStatus, sub: true });
      stop = () => camera.stop();
    }
    return () => {
      active = false;
      clearTimeout(reset);
      stop();
    };
  }, [key, socketURL, apiBase]);

  return state;
}
