import { useCallback, useEffect, useState } from "react";
import { useServer } from "../context/ServerContext";
import { useAppSocket } from "../context/appSocket";
import { camerasApi } from "./api";

// The saved network cameras: { cameras (null while loading), ffmpeg, reload }.
// Refetches when any phone changes them.
export function useCameras() {
  const { apiBase } = useServer();
  const socket = useAppSocket();
  const [state, setState] = useState({ cameras: null, ffmpeg: true });

  const reload = useCallback(
    () =>
      camerasApi(apiBase).then(
        (data) => setState({ cameras: data.cameras ?? [], ffmpeg: data.ffmpeg !== false }),
        () => setState((current) => ({ ...current, cameras: current.cameras ?? [] }))
      ),
    [apiBase]
  );

  useEffect(() => {
    reload();
    if (!socket) return undefined;
    socket.on("cameras:changed", reload);
    socket.on("connect", reload);
    return () => {
      socket.off("cameras:changed", reload);
      socket.off("connect", reload);
    };
  }, [socket, reload]);

  return { ...state, reload };
}
