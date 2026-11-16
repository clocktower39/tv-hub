import { useEffect, useState, useSyncExternalStore } from "react";
import { useServer } from "../context/ServerContext";
import { adminApi, adminSnapshot, subscribeAdmin } from "./adminStore";

// Whether the server has an admin PIN and whether this phone is unlocked:
// { pinSet, unlocked }, { offline: true } when the server can't be reached,
// null until the first answer. Asks again whenever this phone's token
// changes (unlocked, locked, PIN changed).
export function useAdminStatus() {
  const { apiBase } = useServer();
  const { version } = useSyncExternalStore(subscribeAdmin, adminSnapshot);
  const [status, setStatus] = useState(null);

  useEffect(() => {
    let cancelled = false;
    adminApi(apiBase)
      .then((result) => {
        if (!cancelled) setStatus(result);
      })
      .catch(() => {
        if (!cancelled) setStatus({ offline: true });
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase, version]);

  return status;
}
