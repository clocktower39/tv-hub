import React, { useEffect, useState } from "react";
import QrCode from "../lib/QrCode";
import { useServer } from "../context/ServerContext";

const isLocalName = (host) =>
  host === "localhost" || host === "127.0.0.1" || host === "[::1]";

// Where a phone can open this app: the address this page was loaded from,
// or, when that is "localhost" (a TV running on the Pi itself), the Pi's
// address on the network.
function usePhoneOrigin() {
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

// The link a phone opens to control this TV; it carries the TV's pairing
// code, so scanning replaces typing the 4 digits.
function pairLink(origin, screenId, code) {
  const params = new URLSearchParams({ pair: screenId, code });
  return `${origin}/screens?${params}`;
}

// A QR code for pairing a phone with this TV. Renders nothing until it knows
// an address a phone can reach.
function PairQr({ screenId, code, hidden = false, size = 132 }) {
  const origin = usePhoneOrigin();
  if (!origin) return null;
  return (
    <div className={`watch-pair-qr${hidden ? " watch-pair-qr--hidden" : ""}`}>
      <QrCode
        text={pairLink(origin, screenId, code)}
        size={size}
        label="QR code to control this TV from a phone"
      />
      <span>Scan to control this TV</span>
    </div>
  );
}

export default PairQr;
