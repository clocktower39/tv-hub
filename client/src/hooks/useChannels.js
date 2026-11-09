import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { useServer } from "../context/ServerContext";

// Live status of every channel: [{ id, live, review, watchers }]. Empty until
// the server answers (or when it is unreachable).
export function useChannels() {
  const { socketURL } = useServer();
  const [channels, setChannels] = useState([]);

  useEffect(() => {
    const socket = io(socketURL, { transports: ["websocket"] });
    socket.on("connect", () => socket.emit("channels:subscribe"));
    socket.on("channels:state", (next) => {
      if (Array.isArray(next)) setChannels(next);
    });
    return () => socket.disconnect();
  }, [socketURL]);

  return channels;
}

export function channelLabel(id) {
  return `Channel ${id}`;
}
