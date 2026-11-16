import React from "react";
import QrCode from "../lib/QrCode";
import { usePhoneOrigin } from "./usePhoneOrigin";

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
