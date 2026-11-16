// Calls to the server's /api/tvs routes. Each resolves to the JSON body or
// throws an Error whose message is fit to show (the server writes them for
// people), with .code from the server ("NOT_PAIRED", "OFFLINE", …).
//
// Requests go through adminFetch: when an admin PIN is set and the route
// changes the setup, it asks for the PIN and tries again (see ../admin).
import { adminFetch } from "../admin/adminStore";

export async function tvApi(apiBase, path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await adminFetch(`${apiBase}/api/tvs${path}`, {
      method,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error("Can't reach the TV Hub server."), { code: "SERVER" });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(
      new Error(data.error || `The server answered ${response.status}.`),
      { code: data.code || null, status: response.status }
    );
  }
  return data;
}

// The TV's address is in the URL so a TV moved to another address doesn't
// show the old one's cached icons.
export const iconURL = (apiBase, tv, appId) =>
  `${apiBase}/api/tvs/${encodeURIComponent(tv.id)}/apps/${encodeURIComponent(
    appId
  )}/icon?host=${encodeURIComponent(tv.host ?? "")}`;

export const TV_TYPES = [
  {
    type: "samsung",
    label: "Samsung",
    hint: "Pair, then press Allow on the TV. For turning the TV on, enable Settings → General → Network → Expert settings → Power on with mobile.",
  },
  {
    type: "lg",
    label: "LG webOS",
    hint: "Pair, then accept the prompt on the TV. For turning the TV on, enable Turn on via Wi-Fi (or Mobile TV on).",
  },
  {
    type: "roku",
    label: "Roku",
    hint: "No pairing. On the Roku set Settings → System → Advanced system settings → Control by mobile apps → Permissive.",
  },
  {
    type: "android",
    label: "Android / Google TV",
    hint: "Turn on Developer options → Network debugging on the TV and install adb on the Pi (sudo apt install -y adb). Pair, then allow on the TV.",
  },
];

export const typeInfo = (type) => TV_TYPES.find((entry) => entry.type === type);
