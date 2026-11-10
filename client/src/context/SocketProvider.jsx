import React, { useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import { useServer } from "./ServerContext";
import { AppSocketContext } from "./appSocket";

// Shares one Socket.IO connection (channel status, screen control) with the
// whole page. It connects after the children's effects have attached their
// listeners, so they all see the first "connect".
export function SocketProvider({ children }) {
  const { socketURL } = useServer();
  const socket = useMemo(
    () => io(socketURL, { transports: ["websocket"], autoConnect: false }),
    [socketURL]
  );
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.connect();
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.disconnect();
    };
  }, [socket]);

  const value = useMemo(() => ({ socket, connected }), [socket, connected]);
  return (
    <AppSocketContext.Provider value={value}>
      {children}
    </AppSocketContext.Provider>
  );
}
