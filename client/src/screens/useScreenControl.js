import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAppSocket } from "../context/appSocket";
import {
  addToken,
  loadScreenIdentity,
  newPairingCode,
  randomString,
  saveScreenIdentity,
} from "./screenIdentity";

// TV side of remote control. Registers this Watch page as a screen, reports
// `state` to the server (at most once a second), answers pairing attempts and
// hands commands from paired phones to `onCommand(type, value)`.
//
// Returns { name, code, remoteActive, resetPairing }. remoteActive is true
// for a few seconds after a phone sent a command, so the TV can show that a
// phone is in charge. resetPairing makes a new code and unpairs every phone.

const REMOTE_BADGE_MS = 4000;
const STATE_INTERVAL_MS = 1000;
// Wrong codes in a row before pairing pauses, and for how long.
const MAX_FAILED_PAIRS = 5;
const PAIR_LOCK_MS = 60_000;

export function useScreenControl(state, onCommand) {
  const socket = useAppSocket();
  const [identity, setIdentity] = useState(loadScreenIdentity);
  const [remoteActive, setRemoteActive] = useState(false);
  const identityRef = useRef(identity);
  const stateRef = useRef(state);
  const lastSentRef = useRef({ payload: "", at: 0 });
  const sendTimerRef = useRef(null);
  const badgeTimerRef = useRef(null);
  const pairingRef = useRef({ failures: 0, lockedUntil: 0 });

  const updateIdentity = (next) => {
    identityRef.current = next;
    saveScreenIdentity(next);
    setIdentity(next);
  };

  const showRemoteBadge = () => {
    setRemoteActive(true);
    clearTimeout(badgeTimerRef.current);
    badgeTimerRef.current = setTimeout(
      () => setRemoteActive(false),
      REMOTE_BADGE_MS
    );
  };

  const reply = (targetId, body) =>
    socket?.emit("screen:reply", { targetId, ...body });

  const handlePair = useEffectEvent(({ code, fromId } = {}) => {
    const pairing = pairingRef.current;
    if (Date.now() < pairing.lockedUntil) {
      reply(fromId, { type: "pair", ok: false, reason: "locked" });
      return;
    }
    if (code !== identityRef.current.code) {
      pairing.failures += 1;
      if (pairing.failures >= MAX_FAILED_PAIRS) {
        pairing.failures = 0;
        pairing.lockedUntil = Date.now() + PAIR_LOCK_MS;
      }
      reply(fromId, { type: "pair", ok: false, reason: "wrong-code" });
      return;
    }
    pairing.failures = 0;
    const token = randomString(24);
    updateIdentity(addToken(identityRef.current, token));
    reply(fromId, { type: "pair", ok: true, token });
    showRemoteBadge();
  });

  const handleCommand = useEffectEvent((command = {}) => {
    const { token, type, value, fromId } = command;
    if (typeof type !== "string") return;
    if (!identityRef.current.tokens.includes(token)) {
      reply(fromId, { type: "unauthorized" });
      return;
    }
    if (type === "rename") {
      const name = String(value ?? "").trim().slice(0, 40);
      if (name) updateIdentity({ ...identityRef.current, name });
    } else {
      onCommand(type, value);
    }
    showRemoteBadge();
  });

  // Sends the latest state and name if they changed since the last send.
  const flushState = useEffectEvent(() => {
    sendTimerRef.current = null;
    if (!socket?.connected) return;
    const { name } = identityRef.current;
    const payload = JSON.stringify({ name, state: stateRef.current });
    if (payload === lastSentRef.current.payload) return;
    lastSentRef.current = { payload, at: Date.now() };
    socket.emit("screen:state", { name, state: stateRef.current });
  });

  useEffect(() => {
    if (!socket) return undefined;
    const register = () => {
      const { id, key, name } = identityRef.current;
      lastSentRef.current = {
        payload: JSON.stringify({ name, state: stateRef.current }),
        at: Date.now(),
      };
      socket.emit("screen:register", {
        screenId: id,
        key,
        name,
        state: stateRef.current,
      });
    };
    const onPair = (request) => handlePair(request);
    const onCommandEvent = (command) => handleCommand(command);
    const onRejected = () =>
      console.warn("Another device already uses this screen id.");
    socket.on("connect", register);
    socket.on("screen:pair", onPair);
    socket.on("screen:command", onCommandEvent);
    socket.on("screen:rejected", onRejected);
    if (socket.connected) register();
    return () => {
      socket.off("connect", register);
      socket.off("screen:pair", onPair);
      socket.off("screen:command", onCommandEvent);
      socket.off("screen:rejected", onRejected);
      socket.emit("screen:unregister");
      clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
      clearTimeout(badgeTimerRef.current);
    };
  }, [socket]);

  // Throttled report of state changes (and renames) to the phones: at most
  // one message a second however often the TV re-renders.
  useEffect(() => {
    stateRef.current = state;
    if (sendTimerRef.current) return;
    const wait = Math.max(
      0,
      STATE_INTERVAL_MS - (Date.now() - lastSentRef.current.at)
    );
    sendTimerRef.current = setTimeout(flushState, wait);
  });

  const resetPairing = () =>
    updateIdentity({ ...identityRef.current, code: newPairingCode(), tokens: [] });

  return {
    name: identity.name,
    code: identity.code,
    remoteActive,
    resetPairing,
  };
}
