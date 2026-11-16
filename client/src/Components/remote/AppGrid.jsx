import React, { useState } from "react";
import { Button, CircularProgress, IconButton } from "@mui/material";
import {
  ConnectedTvRounded,
  PushPinOutlined,
  PushPinRounded,
  RefreshRounded,
} from "@mui/icons-material";
import { useServer } from "../../context/ServerContext";
import { iconURL, tvApi } from "../../tvs/api";
import { useKeyFeedback } from "./keyFeedback";

// A stable colour per app name for apps without an icon.
function hue(text) {
  let sum = 0;
  for (const char of text) sum = (sum * 31 + char.charCodeAt(0)) % 360;
  return sum;
}

export function AppIcon({ tv, app, size = 56 }) {
  const { apiBase } = useServer();
  const [broken, setBroken] = useState(false);
  if (app.icon && !broken) {
    return (
      <img
        className="tvc-app__img"
        src={iconURL(apiBase, tv, app.id)}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span
      className="tvc-app__letter"
      style={{ "--app-hue": hue(app.name || app.id), width: size, height: size }}
      aria-hidden="true"
    >
      {(app.name || app.id).trim().charAt(0).toUpperCase()}
    </span>
  );
}

// Sends the TV's web browser to this TV Hub's Watch page, turning the
// smart TV into one more TV Hub screen. The address is the one this phone
// loaded TV Hub from; the server swaps "localhost" or a .local name for
// the Pi's address on the TV's network, since a TV can't use those.
function OpenHub({ target }) {
  const { apiBase } = useServer();
  const [state, setState] = useState({ busy: false, note: "", failed: false });

  const open = async () => {
    setState({ busy: true, note: "", failed: false });
    try {
      const { url } = await tvApi(apiBase, `/${encodeURIComponent(target.id)}/open`, {
        method: "POST",
        body: { url: `${window.location.origin}/watch` },
      });
      setState({
        busy: false,
        failed: false,
        note: `Asked the TV to open ${url}${
          url.startsWith("https:")
            ? ". If the TV warns about the certificate, choose to continue."
            : ""
        }`,
      });
    } catch (error) {
      setState({ busy: false, failed: true, note: error.message });
    }
  };

  return (
    <>
      <Button
        size="small"
        startIcon={state.busy ? <CircularProgress size={14} /> : <ConnectedTvRounded />}
        onClick={open}
        disabled={state.busy}
      >
        Open TV Hub on this TV
      </Button>
      {state.note && (
        <p
          className={`tvc-hint tvc-apps-note${state.failed ? " tvc-apps-note--bad" : ""}`}
          role="status"
        >
          {state.note}
        </p>
      )}
    </>
  );
}

// The TV's installed apps. Tap opens it on the TV; the pin adds it to the
// remote's shortcut row.
function AppGrid({ target, apps, buttons, onPin }) {
  const { apiBase } = useServer();
  const report = useKeyFeedback();
  const [opening, setOpening] = useState(null);

  const pinned = new Set(
    buttons.flatMap((button) =>
      button.steps.length === 1 && button.steps[0].type === "app"
        ? [button.steps[0].appId]
        : []
    )
  );

  const open = async (app) => {
    navigator.vibrate?.(10);
    setOpening(app.id);
    try {
      await tvApi(apiBase, `/${encodeURIComponent(target.id)}/launch`, {
        method: "POST",
        body: { appId: app.id },
      });
    } catch (error) {
      report(error.message);
    } finally {
      setOpening(null);
    }
  };

  if (apps.loading && !apps.apps) {
    return (
      <div className="tvc-apps-empty">
        <CircularProgress size={28} />
        <span>Asking the TV for its apps…</span>
      </div>
    );
  }
  if (apps.error) {
    return (
      <div className="tvc-apps-empty">
        <span>{apps.error}</span>
        <Button startIcon={<RefreshRounded />} onClick={apps.reload}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="tvc-apps">
      {apps.apps?.length === 0 && (
        <p className="tvc-hint">
          The TV didn't list any apps. Add one as a shortcut with its app ID
          instead (Edit shortcuts → Open app → Other app).
        </p>
      )}
      <ul className="tvc-app-grid">
        {apps.apps?.map((app) => (
          <li key={app.id} className="tvc-app">
            <button
              type="button"
              className="tvc-app__open"
              onClick={() => open(app)}
              disabled={opening === app.id}
              aria-label={`Open ${app.name} on the TV`}
            >
              <AppIcon tv={target} app={app} />
              <span className="tvc-app__name">{app.name}</span>
            </button>
            <IconButton
              size="small"
              className="tvc-app__pin"
              aria-label={pinned.has(app.id) ? `${app.name} is a shortcut` : `Add ${app.name} to shortcuts`}
              disabled={pinned.has(app.id)}
              onClick={() => onPin(app)}
            >
              {pinned.has(app.id) ? (
                <PushPinRounded fontSize="inherit" />
              ) : (
                <PushPinOutlined fontSize="inherit" />
              )}
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="tvc-apps-foot">
        <Button
          size="small"
          startIcon={apps.loading ? <CircularProgress size={14} /> : <RefreshRounded />}
          onClick={apps.reload}
          disabled={apps.loading}
        >
          Refresh apps
        </Button>
        {target.openUrl && <OpenHub target={target} />}
      </div>
    </div>
  );
}

export default AppGrid;
