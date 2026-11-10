import { createContext, useContext } from "react";

// Where the remote's keys go. The default is the Pi's HDMI-CEC link (the
// remote page swaps in the picked smart TV). send(key) resolves to
// { ok: true } or { ok: false, message }; supports(key) says whether the
// target has that key at all.
export const RemoteTargetContext = createContext(null);
export const useRemoteTarget = () => useContext(RemoteTargetContext);
