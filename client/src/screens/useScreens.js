import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { useServer } from "../context/ServerContext";

const LINKED_KEY = "screens.linked";

function readLinked() {
  try {
    return localStorage.getItem(LINKED_KEY) || null;
  } catch {
    return null;
  }
}

// Phone side of remote control: the list of TVs, the one this phone is
// linked to (remembered), and send(type, value) to command it.
export function useScreens() {
  const { socketURL } = useServer();
  const [screens, setScreens] = useState(null); // null until the first list
  const [connected, setConnected] = useState(false);
  const [linkedId, setLinkedId] = useState(readLinked);
  const socketRef = useRef(null);

  useEffect(() => {
    const socket = io(socketURL, { transports: ["websocket"] });
    socketRef.current = socket;
    socket.on("connect", () => {
      setConnected(true);
      socket.emit("screens:subscribe");
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("screens:list", (list) => {
      if (Array.isArray(list)) setScreens(list);
    });
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [socketURL]);

  const link = useCallback((id) => {
    setLinkedId(id);
    try {
      if (id) localStorage.setItem(LINKED_KEY, id);
      else localStorage.removeItem(LINKED_KEY);
    } catch {
      // The link just won't be remembered.
    }
  }, []);

  const send = useCallback(
    (type, value) => {
      if (!linkedId) return;
      socketRef.current?.emit("screen:command", {
        screenId: linkedId,
        type,
        value,
      });
    },
    [linkedId]
  );

  const linked = screens?.find((screen) => screen.id === linkedId) ?? null;
  return { screens, connected, linkedId, linked, link, send };
}
