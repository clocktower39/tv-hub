import { useCallback, useEffect, useState } from "react";
import { useServer } from "../context/ServerContext";
import { useAppSocket } from "../context/appSocket";
import { clipsApi } from "./api";

// The clips kept on the Pi, newest first:
// { clips (null while loading), usedBytes, maxBytes, error, reload }.
// Refetches when any phone or TV saves, renames or deletes one.
export function useClips() {
  const { apiBase } = useServer();
  const socket = useAppSocket();
  const [state, setState] = useState({ clips: null, usedBytes: 0, maxBytes: 0, error: "" });

  const reload = useCallback(
    () =>
      clipsApi(apiBase).then(
        (data) =>
          setState({
            clips: data.clips ?? [],
            usedBytes: data.usedBytes ?? 0,
            maxBytes: data.maxBytes ?? 0,
            error: "",
          }),
        (problem) =>
          setState((current) => ({ ...current, clips: current.clips ?? [], error: problem.message }))
      ),
    [apiBase]
  );

  useEffect(() => {
    reload();
    if (!socket) return undefined;
    socket.on("clips:changed", reload);
    socket.on("connect", reload);
    return () => {
      socket.off("clips:changed", reload);
      socket.off("connect", reload);
    };
  }, [socket, reload]);

  return { ...state, reload };
}
