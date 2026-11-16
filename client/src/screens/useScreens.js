import { useCallback, useEffect, useRef, useState } from "react";
import {
  subscribe,
  useAppSocket,
  useAppSocketConnected,
} from "../context/appSocket";

const LINKED_KEY = "screens.linked";
const TOKENS_KEY = "screens.tokens";
const PAIR_TIMEOUT_MS = 5000;

function readLinked() {
  try {
    return localStorage.getItem(LINKED_KEY) || null;
  } catch {
    return null;
  }
}

function readTokens() {
  try {
    const saved = JSON.parse(localStorage.getItem(TOKENS_KEY));
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function writeTokens(tokens) {
  try {
    localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // Pairings just won't be remembered.
  }
}

// Phone side of remote control: the list of TVs, the one this phone is
// linked to (remembered), pairing with a TV's code, and send(type, value)
// to command the linked TV.
export function useScreens() {
  const socket = useAppSocket();
  const [screens, setScreens] = useState(null); // null until the first list
  const [snapshot, setSnapshot] = useState(null);
  const connected = useAppSocketConnected();
  const [linkedId, setLinkedId] = useState(readLinked);
  // screenId -> token from pairing with that TV.
  const [tokens, setTokens] = useState(readTokens);
  const pendingPairRef = useRef(null); // { screenId, resolve, timer }

  const updateTokens = useCallback((change) => {
    setTokens((current) => {
      const next = change(current);
      writeTokens(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const onList = (list) => {
      if (Array.isArray(list)) setScreens(list);
    };
    // One TV's state changed.
    const onUpdate = (entry) => {
      if (!entry?.id) return;
      setScreens((current) =>
        current?.map((screen) => (screen.id === entry.id ? entry : screen)) ??
        current
      );
    };
    const onReply = (reply = {}) => {
      if (reply.type === "unauthorized") {
        // The TV made a new code (or forgot us): pair again.
        updateTokens((current) => {
          const next = { ...current };
          delete next[reply.screenId];
          return next;
        });
      } else if (reply.type === "snapshot") {
        // A still of the TV's picture, asked for by the draw pad.
        setSnapshot({
          screenId: reply.screenId,
          image: typeof reply.image === "string" ? reply.image : null,
          width: Number(reply.width) || 16,
          height: Number(reply.height) || 9,
          error: typeof reply.error === "string" ? reply.error : null,
        });
      } else if (reply.type === "pair") {
        const pending = pendingPairRef.current;
        if (!pending || pending.screenId !== reply.screenId) return;
        clearTimeout(pending.timer);
        pendingPairRef.current = null;
        if (reply.ok && typeof reply.token === "string") {
          updateTokens((current) => ({
            ...current,
            [reply.screenId]: reply.token,
          }));
          pending.resolve({ ok: true });
        } else {
          pending.resolve({ ok: false, reason: reply.reason });
        }
      }
    };
    socket.on("screens:list", onList);
    socket.on("screens:update", onUpdate);
    socket.on("screen:reply", onReply);
    const release = subscribe(socket, "screens");
    return () => {
      socket.off("screens:list", onList);
      socket.off("screens:update", onUpdate);
      socket.off("screen:reply", onReply);
      release();
    };
  }, [socket, updateTokens]);

  const link = useCallback((id) => {
    setLinkedId(id);
    try {
      if (id) localStorage.setItem(LINKED_KEY, id);
      else localStorage.removeItem(LINKED_KEY);
    } catch {
      // The link just won't be remembered.
    }
  }, []);

  // Resolves to { ok } or { ok: false, reason: "wrong-code" | "locked" |
  // "no-answer" }.
  const pair = useCallback(
    (screenId, code) =>
      new Promise((resolve) => {
        const previous = pendingPairRef.current;
        if (previous) {
          clearTimeout(previous.timer);
          previous.resolve({ ok: false, reason: "no-answer" });
        }
        const timer = setTimeout(() => {
          pendingPairRef.current = null;
          resolve({ ok: false, reason: "no-answer" });
        }, PAIR_TIMEOUT_MS);
        pendingPairRef.current = { screenId, resolve, timer };
        socket?.emit("screen:pair", { screenId, code });
      }),
    [socket]
  );

  const send = useCallback(
    (type, value) => {
      const token = tokens[linkedId];
      if (!linkedId || !token) return;
      socket?.emit("screen:command", {
        screenId: linkedId,
        token,
        type,
        value,
      });
    },
    [linkedId, socket, tokens]
  );

  const linked = screens?.find((screen) => screen.id === linkedId) ?? null;
  const isPaired = useCallback((id) => Boolean(tokens[id]), [tokens]);
  const clearSnapshot = useCallback(() => setSnapshot(null), []);
  return {
    screens,
    connected,
    linkedId,
    linked,
    link,
    pair,
    isPaired,
    send,
    snapshot,
    clearSnapshot,
  };
}
