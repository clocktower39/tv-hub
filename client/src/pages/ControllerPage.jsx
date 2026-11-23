import React, { useMemo, useState } from "react";
import { Button, CircularProgress, ToggleButton, ToggleButtonGroup } from "@mui/material";
import {
  PowerSettingsNewRounded,
  InputRounded,
  SettingsRounded,
  SkipPreviousRounded,
  FastRewindRounded,
  PlayArrowRounded,
  PauseRounded,
  FastForwardRounded,
  SkipNextRounded,
  VolumeOffRounded,
  ArrowBackRounded,
  HomeRounded,
  MenuRounded,
  ExpandMoreRounded,
  LinkRounded,
} from "@mui/icons-material";
import ControllerKeyButton from "../Components/ControllerKeyButton";
import KeyFeedbackProvider from "../Components/remote/KeyFeedbackProvider";
import { useKeyFeedback } from "../Components/remote/keyFeedback";
import { RemoteTargetContext } from "../Components/remote/remoteTarget";
import DPad from "../Components/remote/DPad";
import VolumeRocker from "../Components/remote/VolumeRocker";
import TargetPicker, { TargetIcon } from "../Components/remote/TargetPicker";
import TvManager from "../Components/remote/TvManager";
import AppGrid from "../Components/remote/AppGrid";
import Shortcuts from "../Components/remote/Shortcuts";
import ShortcutEditor from "../Components/remote/ShortcutEditor";
import TvKeyboard from "../Components/remote/TvKeyboard";
import { useServer } from "../context/ServerContext";
import { tvApi } from "../tvs/api";
import { useTvApps, useTvButtons, useTvStatus, useTvs } from "../tvs/useTvs";
import "./ControllerPage.css";
import "../Components/remote/tvControls.css";

// Keys are the CEC key names (the server maps them for smart TVs). Note
// "fast-forward" is the scan key and "forward" is skip to next; they are not
// interchangeable.
const SYSTEM_KEYS = [
  { key: "power-toggle-function", label: "Power", caption: "Power", icon: <PowerSettingsNewRounded />, className: "rkey--power" },
  { key: "input-select", label: "Input", caption: "Input", icon: <InputRounded /> },
  { key: "setup-menu", label: "TV settings", caption: "TV setup", icon: <SettingsRounded /> },
];

const NAV_KEYS = [
  { key: "exit", label: "Back", caption: "Back", icon: <ArrowBackRounded /> },
  { key: "root-menu", label: "Home", caption: "Home", icon: <HomeRounded /> },
  { key: "contents-menu", label: "Menu", caption: "Menu", icon: <MenuRounded /> },
];

const MEDIA_KEYS = [
  { key: "backward", label: "Previous", icon: <SkipPreviousRounded /> },
  { key: "rewind", label: "Rewind", icon: <FastRewindRounded /> },
  { key: "play", label: "Play", icon: <PlayArrowRounded /> },
  { key: "pause", label: "Pause", icon: <PauseRounded /> },
  { key: "fast-forward", label: "Fast forward", icon: <FastForwardRounded /> },
  { key: "forward", label: "Next", icon: <SkipNextRounded /> },
];

function CaptionedKey({ keyName, label, caption, icon, className = "" }) {
  return (
    <div className="remote__captioned">
      <ControllerKeyButton
        keyName={keyName}
        label={label}
        className={className}
        icon={icon}
      />
      <span className="remote__caption" aria-hidden="true">
        {caption}
      </span>
    </div>
  );
}

function Keypad() {
  return (
    <div className="remote" aria-label="TV remote">
      <div className="remote__row" role="group" aria-label="TV">
        {SYSTEM_KEYS.map(({ key, ...rest }) => (
          <CaptionedKey key={key} keyName={key} {...rest} />
        ))}
      </div>

      <DPad />

      <div className="remote__row" role="group" aria-label="Menus">
        {NAV_KEYS.map(({ key, ...rest }) => (
          <CaptionedKey key={key} keyName={key} {...rest} />
        ))}
      </div>

      <div
        className="remote__row remote__row--media"
        role="group"
        aria-label="Playback"
      >
        {MEDIA_KEYS.map(({ key, label, icon }) => (
          <ControllerKeyButton
            key={key}
            keyName={key}
            label={label}
            className="rkey--small"
            icon={icon}
          />
        ))}
      </div>

      <div className="remote__row remote__row--volume">
        <VolumeRocker />
        <ControllerKeyButton
          keyName="mute"
          label="Mute"
          icon={<VolumeOffRounded />}
        />
      </div>
    </div>
  );
}

const PAIR_HINTS = {
  samsung: "Tap Pair, then Allow on the TV.",
  lg: "Tap Pair, then accept on the TV.",
  android: "Needs Network debugging on the TV. Tap Pair, then Allow.",
};

// The header pill: how the picked TV is doing.
function statusPill(target, status) {
  if (!target) return null;
  if (target.type === "cec") {
    if (!status) return { label: "Checking…", tone: "muted" };
    if (status.unknown) return { label: "Server offline", tone: "bad" };
    if (status.mode === "disabled") return { label: "Test mode (CEC off)", tone: "warn" };
    return status.online
      ? { label: "HDMI-CEC ready", tone: "ok" }
      : { label: "Connecting to TV…", tone: "warn" };
  }
  if (!target.paired) return { label: "Not paired", tone: "warn" };
  if (!status) return { label: "Checking…", tone: "muted" };
  if (!status.online) return { label: "TV off or offline", tone: "bad" };
  if (status.power === "standby") return { label: "Standby", tone: "warn" };
  return { label: "Connected", tone: "ok" };
}

function PairBanner({ target, onPaired }) {
  const { apiBase } = useServer();
  const report = useKeyFeedback();
  const [pairing, setPairing] = useState(false);

  const pair = async () => {
    setPairing(true);
    try {
      await tvApi(apiBase, `/${encodeURIComponent(target.id)}/pair`, { method: "POST" });
      onPaired();
    } catch (error) {
      report(error.message);
    } finally {
      setPairing(false);
    }
  };

  return (
    <div className="tvc-banner">
      <div className="tvc-banner__text">
        <strong>
          {pairing ? "Check the TV" : `Pair with ${target.name}`}
        </strong>
        <span>
          {pairing
            ? "Allow TV Hub on the TV's pop-up (waits 30 s)."
            : PAIR_HINTS[target.type]}
        </span>
      </div>
      <Button
        variant="contained"
        onClick={pair}
        disabled={pairing}
        startIcon={pairing ? <CircularProgress size={16} /> : <LinkRounded />}
      >
        {pairing ? "Waiting" : "Pair"}
      </Button>
    </div>
  );
}

function RemoteBody() {
  const { apiBase } = useServer();
  const tvs = useTvs();
  const target = tvs.selected;
  const status = useTvStatus(target?.id);
  const apps = useTvApps(target);
  const { buttons, save } = useTvButtons(target?.id);
  const [view, setView] = useState("remote");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const report = useKeyFeedback();

  const remoteTarget = useMemo(() => {
    // No TV yet (the list is loading, or didn't load): keys go nowhere,
    // rather than to the Pi's HDMI TV by default.
    if (!target) {
      return {
        supports: () => true,
        send: async () => ({ ok: false, message: "Still finding your TVs. Try again in a moment." }),
      };
    }
    const keys = new Set(target.keys);
    return {
      supports: (key) => keys.has(key),
      send: (key) =>
        tvApi(apiBase, `/${encodeURIComponent(target.id)}/key`, {
          method: "POST",
          body: { key },
        }).then(
          () => ({ ok: true }),
          (error) => ({ ok: false, message: error.message })
        ),
    };
  }, [apiBase, target]);

  const showApps = Boolean(target?.apps) && view === "apps";
  const pill = statusPill(target, status);

  return (
    <RemoteTargetContext.Provider value={remoteTarget}>
      <div className="remote-page">
        <header className="tvc-header">
          <button
            type="button"
            className="tvc-target"
            onClick={() => setPickerOpen(true)}
            aria-label={`Controlling ${target?.name ?? "…"}${pill ? `, ${pill.label}` : ""}. Change TV`}
          >
            <span className="tvc-target__icon">
              <TargetIcon type={target?.type} />
              {pill && <span className={`tvc-target__dot tvc-target__dot--${pill.tone}`} />}
            </span>
            <span className="tvc-target__text">
              <span className="tvc-target__name">{target?.name ?? "Loading…"}</span>
              <span className="tvc-target__status">{pill?.label ?? ""}</span>
            </span>
            <ExpandMoreRounded fontSize="small" />
          </button>
          {target?.apps && (
            <ToggleButtonGroup
              className="tvc-views"
              exclusive
              size="small"
              value={view}
              onChange={(_, next) => next && setView(next)}
              aria-label="Show"
            >
              <ToggleButton value="remote">Remote</ToggleButton>
              <ToggleButton value="apps">Apps</ToggleButton>
            </ToggleButtonGroup>
          )}
        </header>

        {target && target.type !== "cec" && !target.paired && (
          <PairBanner target={target} onPaired={tvs.reload} />
        )}

        {target && (
          <Shortcuts
            target={target}
            buttons={buttons}
            onEdit={() => setEditorOpen(true)}
            onKeyboard={() => setKeyboardOpen(true)}
          />
        )}

        <main className={`remote-stage${showApps ? " remote-stage--apps" : ""}`}>
          {showApps ? (
            <AppGrid
              target={target}
              apps={apps}
              buttons={buttons}
              onPin={(app) =>
                save([
                  ...buttons,
                  {
                    label: app.name,
                    color: "default",
                    steps: [{ type: "app", appId: app.id, name: app.name }],
                  },
                ]).catch((error) => report(error.message))
              }
            />
          ) : (
            <Keypad />
          )}
        </main>
      </div>

      <TargetPicker
        open={pickerOpen}
        targets={tvs.targets ?? []}
        selectedId={target?.id}
        onSelect={(id) => {
          tvs.select(id);
          setPickerOpen(false);
          setKeyboardOpen(false);
          setView("remote");
        }}
        onManage={() => {
          setPickerOpen(false);
          setManagerOpen(true);
        }}
        onClose={() => setPickerOpen(false)}
      />
      {managerOpen && (
        <TvManager
          targets={tvs.targets ?? []}
          onClose={() => setManagerOpen(false)}
          onChanged={tvs.reload}
          onUse={(id) => {
            tvs.select(id);
            setManagerOpen(false);
          }}
        />
      )}
      {keyboardOpen && target?.text && (
        <TvKeyboard target={target} onClose={() => setKeyboardOpen(false)} />
      )}
      {editorOpen && target && (
        <ShortcutEditor
          target={target}
          keys={tvs.keys}
          apps={apps.apps ?? []}
          buttons={buttons}
          onSave={save}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </RemoteTargetContext.Provider>
  );
}

function ControllerPage() {
  return (
    <KeyFeedbackProvider>
      <RemoteBody />
    </KeyFeedbackProvider>
  );
}

export default ControllerPage;
