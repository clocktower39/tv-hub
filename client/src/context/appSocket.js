import { createContext, useContext } from "react";

// One Socket.IO connection per page for channel status and screen control
// (see SocketProvider). WebRTC signalling keeps its own connections, since
// those join one broadcast room each and are rebuilt on every restart.
export const AppSocketContext = createContext({
  socket: null,
  connected: false,
});

// The shared socket (null outside a SocketProvider) and whether it's
// connected right now.
export const useAppSocket = () => useContext(AppSocketContext).socket;
export const useAppSocketConnected = () =>
  useContext(AppSocketContext).connected;

// Joins a server-side subscription ("channels" or "screens") on `socket`,
// counted so two users of the same socket don't unsubscribe each other.
// Every new user asks again (joining twice is harmless), since the server
// only sends its snapshot in reply to a subscribe. Resubscribes after
// reconnects. Returns the release function.
export function subscribe(socket, name) {
  socket.subscriptions ??= new Map();
  const count = socket.subscriptions.get(name) ?? 0;
  socket.subscriptions.set(name, count + 1);
  const join = () => socket.emit(`${name}:subscribe`);
  socket.on("connect", join);
  if (socket.connected) join();
  return () => {
    socket.off("connect", join);
    const left = socket.subscriptions.get(name) - 1;
    socket.subscriptions.set(name, left);
    if (left === 0) socket.emit(`${name}:unsubscribe`);
  };
}
