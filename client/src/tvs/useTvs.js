import { useCallback, useEffect, useState } from "react";
import { useServer } from "../context/ServerContext";
import { useAppSocket } from "../context/appSocket";
import { tvApi } from "./api";

const SELECTED_KEY = "remote.target";

function readSelected() {
  try {
    return localStorage.getItem(SELECTED_KEY) || "cec";
  } catch {
    return "cec";
  }
}

// Re-runs `load` whenever the server says `event` happened (another phone
// added a TV, paired, edited buttons …).
function useServerEvent(event, handler) {
  const socket = useAppSocket();
  useEffect(() => {
    if (!socket) return undefined;
    socket.on(event, handler);
    socket.on("connect", handler);
    return () => {
      socket.off(event, handler);
      socket.off("connect", handler);
    };
  }, [socket, event, handler]);
}

// Every TV the remote can drive (HDMI-CEC first), the key list, and which
// one this phone has picked (remembered).
export function useTvs() {
  const { apiBase } = useServer();
  const [state, setState] = useState({ targets: null, keys: [], error: null });
  const [selectedId, setSelectedId] = useState(readSelected);

  const reload = useCallback(() => {
    tvApi(apiBase, "")
      .then(({ targets, keys }) => setState({ targets, keys, error: null }))
      .catch((error) =>
        setState((current) => ({ ...current, error: error.message }))
      );
  }, [apiBase]);

  useEffect(() => {
    reload();
  }, [reload]);
  useServerEvent("tvs:changed", reload);

  const select = useCallback((id) => {
    setSelectedId(id);
    try {
      localStorage.setItem(SELECTED_KEY, id);
    } catch {
      // Not remembered.
    }
  }, []);

  const targets = state.targets;
  const selected =
    targets?.find((target) => target.id === selectedId) ??
    targets?.find((target) => target.id === "cec") ??
    null;
  return { ...state, selected, select, reload };
}

// Online / power / paired for one TV, refreshed every few seconds while
// shown.
export function useTvStatus(id) {
  const { apiBase } = useServer();
  const [status, setStatus] = useState(null);
  const [checkedId, setCheckedId] = useState(id);
  if (checkedId !== id) {
    setCheckedId(id);
    setStatus(null);
  }
  const check = useCallback(() => {
    if (!id) return;
    tvApi(apiBase, `/${encodeURIComponent(id)}/status`)
      .then((next) => setStatus({ id, ...next }))
      .catch(() => setStatus({ id, online: false, unknown: true }));
  }, [apiBase, id]);
  useEffect(() => {
    check();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") check();
    }, 6000);
    return () => clearInterval(timer);
  }, [check]);
  useServerEvent("tvs:changed", check);
  return status?.id === id ? status : null;
}

// Installed apps of one TV ([] for HDMI-CEC).
export function useTvApps(target) {
  const { apiBase } = useServer();
  const id = target?.apps ? target.id : null;
  const [state, setState] = useState({ id: null, apps: null, error: null, loading: false });
  const load = useCallback(
    (refresh = false) => {
      if (!id) return;
      tvApi(apiBase, `/${encodeURIComponent(id)}/apps${refresh ? "?refresh=1" : ""}`)
        .then(({ apps }) => setState({ id, apps, error: null, loading: false }))
        .catch((error) =>
          setState({ id, apps: null, error: error.message, loading: false })
        );
    },
    [apiBase, id]
  );
  useEffect(() => {
    load();
  }, [load, target?.paired]);
  if (!id) return { apps: [], error: null, loading: false, reload: () => {} };
  const current = state.id === id ? state : { apps: null, error: null, loading: true };
  const reload = () => {
    setState((now) => ({ ...now, loading: true }));
    load(true);
  };
  return { ...current, reload };
}

// Custom buttons of one TV, shared by every phone.
export function useTvButtons(id) {
  const { apiBase } = useServer();
  const [state, setState] = useState({ id: null, buttons: [] });
  const load = useCallback(() => {
    if (!id) return;
    tvApi(apiBase, `/${encodeURIComponent(id)}/buttons`)
      .then(({ buttons }) => setState({ id, buttons }))
      .catch(() => setState({ id, buttons: [] }));
  }, [apiBase, id]);
  useEffect(() => {
    load();
  }, [load]);
  const socket = useAppSocket();
  useEffect(() => {
    if (!socket) return undefined;
    const onButtons = (event) => {
      if (event?.id === id) load();
    };
    socket.on("tvs:buttons", onButtons);
    return () => socket.off("tvs:buttons", onButtons);
  }, [socket, id, load]);

  const save = useCallback(
    async (buttons) => {
      const result = await tvApi(apiBase, `/${encodeURIComponent(id)}/buttons`, {
        method: "PUT",
        body: { buttons },
      });
      setState({ id, buttons: result.buttons });
      return result.buttons;
    },
    [apiBase, id]
  );
  return { buttons: state.id === id ? state.buttons : [], save };
}

// Timed runs of one TV's buttons, plus the Pi's clock when they were
// fetched and how far it is from this phone's (skew, in ms; positive when
// the Pi is ahead).
export function useTvSchedules(id) {
  const { apiBase } = useServer();
  const [state, setState] = useState({ id: null, schedules: [], clock: null, skew: 0 });
  const accept = useCallback(
    ({ schedules, clock }) =>
      setState({ id, schedules, clock, skew: clock ? clock.now - Date.now() : 0 }),
    [id]
  );
  const load = useCallback(() => {
    if (!id) return;
    tvApi(apiBase, `/${encodeURIComponent(id)}/schedules`)
      .then(accept)
      .catch(() => {});
  }, [apiBase, id, accept]);
  useEffect(() => {
    load();
  }, [load]);
  const socket = useAppSocket();
  useEffect(() => {
    if (!socket) return undefined;
    const onSchedules = (event) => {
      if (event?.id === id) load();
    };
    socket.on("tvs:schedules", onSchedules);
    return () => socket.off("tvs:schedules", onSchedules);
  }, [socket, id, load]);

  const save = useCallback(
    async (schedules) => {
      accept(
        await tvApi(apiBase, `/${encodeURIComponent(id)}/schedules`, {
          method: "PUT",
          body: { schedules },
        })
      );
    },
    [apiBase, id, accept]
  );
  const current = state.id === id ? state : { schedules: [], clock: null, skew: 0 };
  return { schedules: current.schedules, clock: current.clock, skew: current.skew, save };
}
