import { useEffect, useEffectEvent, useRef, useState } from "react";
import { io } from "socket.io-client";
import { useServer } from "../context/ServerContext";
import { loadScreenIdentity, saveScreenName } from "./screenIdentity";

// TV side of remote control. Registers this Watch page as a screen, reports
// `state` to the server whenever it changes, and hands commands from phones
// to `onCommand(type, value)`.
//
// Returns { name, rename, remoteActive }: remoteActive is true for a few
// seconds after a phone sent a command, so the TV can show who's in charge.
const REMOTE_BADGE_MS = 4000;

export function useScreenControl(state, onCommand) {
  const { socketURL } = useServer();
  const [identity, setIdentity] = useState(loadScreenIdentity);
  const [remoteActive, setRemoteActive] = useState(false);
  const socketRef = useRef(null);
  const stateRef = useRef(state);
  const nameRef = useRef(identity.name);
  const lastSentRef = useRef("");
  const badgeTimerRef = useRef(null);

  const handleCommand = useEffectEvent((command) => {
    if (!command || typeof command.type !== "string") return;
    if (command.type === "rename") {
      const name = String(command.value ?? "").trim().slice(0, 40);
      if (name) {
        saveScreenName(name);
        setIdentity((current) => ({ ...current, name }));
      }
    } else {
      onCommand(command.type, command.value);
    }
    setRemoteActive(true);
    clearTimeout(badgeTimerRef.current);
    badgeTimerRef.current = setTimeout(
      () => setRemoteActive(false),
      REMOTE_BADGE_MS
    );
  });

  useEffect(() => {
    const socket = io(socketURL, { transports: ["websocket"] });
    socketRef.current = socket;
    socket.on("connect", () => {
      const name = nameRef.current;
      lastSentRef.current = JSON.stringify({ name, state: stateRef.current });
      socket.emit("screen:register", {
        screenId: identity.id,
        name,
        state: stateRef.current,
      });
    });
    socket.on("screen:command", (command) => handleCommand(command));
    return () => {
      socket.disconnect();
      socketRef.current = null;
      clearTimeout(badgeTimerRef.current);
    };
  }, [socketURL, identity.id]);

  // Report state changes (and renames) to the phones.
  useEffect(() => {
    stateRef.current = state;
    nameRef.current = identity.name;
    const socket = socketRef.current;
    const payload = JSON.stringify({ name: identity.name, state });
    if (!socket?.connected || payload === lastSentRef.current) return;
    lastSentRef.current = payload;
    socket.emit("screen:state", { name: identity.name, state });
  }, [state, identity.name]);

  return { name: identity.name, remoteActive };
}
