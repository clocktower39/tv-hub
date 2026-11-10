import { useEffect, useState } from "react";
import { subscribe, useAppSocket } from "../context/appSocket";

// Live status of every channel: [{ id, live, review, watchers }]. Empty until
// the server answers (or when it is unreachable).
export function useChannels() {
  const socket = useAppSocket();
  const [channels, setChannels] = useState([]);

  useEffect(() => {
    if (!socket) return undefined;
    const onState = (next) => {
      if (Array.isArray(next)) setChannels(next);
    };
    socket.on("channels:state", onState);
    const release = subscribe(socket, "channels");
    return () => {
      socket.off("channels:state", onState);
      release();
    };
  }, [socket]);

  return channels;
}

export function channelLabel(id) {
  return `Channel ${id}`;
}
