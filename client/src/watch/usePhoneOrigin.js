import { useEffect, useState } from "react";
import { useServer } from "../context/ServerContext";

const isLocalName = (host) =>
  host === "localhost" || host === "127.0.0.1" || host === "[::1]";

// Where a phone can open this app: the address this page was loaded from,
// or, when that is "localhost" (a TV running on the Pi itself), the Pi's
// address on the network.
export function usePhoneOrigin() {
  const { apiBase } = useServer();
  const { protocol, hostname, port, origin } = window.location;
  const local = isLocalName(hostname);
  const [lanOrigin, setLanOrigin] = useState(null);

  useEffect(() => {
    if (!local) return undefined;
    let cancelled = false;
    fetch(`${apiBase}/api/address`, { cache: "no-store" })
      .then((response) => response.json())
      .then(({ addresses }) => {
        const address = addresses?.[0]?.address;
        if (!cancelled && address) {
          setLanOrigin(`${protocol}//${address}${port ? `:${port}` : ""}`);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiBase, local, protocol, port]);

  return local ? lanOrigin : origin;
}
