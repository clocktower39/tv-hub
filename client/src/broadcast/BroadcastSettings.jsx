import React from "react";
import {
  FormControlLabel,
  IconButton,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import { Close } from "@mui/icons-material";
import {
  BITRATES,
  FACING_MODES,
  MOTION_MODES,
  ORIENTATIONS,
} from "./settings";
import {
  availableFrameRates,
  availableResolutions,
  supportsContentHint,
  supportsSenderParameters,
} from "./capture";
import { supportsWakeLock } from "./useWakeLock";
import { CHANNELS } from "../webrtc";

function Choice({ label, hint, value, options, onChange, disabled = false }) {
  return (
    <div className="bc-setting">
      <div className="bc-setting-label">
        {label}
        {hint && <span className="bc-setting-hint">{hint}</span>}
      </div>
      <ToggleButtonGroup
        exclusive
        fullWidth
        size="small"
        disabled={disabled}
        value={value}
        onChange={(_, next) => {
          if (next !== null) onChange(next);
        }}
      >
        {options.map((option) => (
          <ToggleButton key={option.value} value={option.value}>
            {option.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  );
}

function BroadcastSettings({
  settings,
  onChange,
  caps,
  cameraCount,
  onClose,
  live,
  channels = [],
}) {
  // Channels another phone is already on (a second phone would take over).
  const busy = new Set(
    channels.filter((entry) => entry.live).map((entry) => entry.id)
  );
  const channelOptions = CHANNELS.map((id) => ({
    value: id,
    label: busy.has(id) && !(live && id === settings.channel) ? `${id} ●` : id,
  }));
  const resolutions = availableResolutions(caps);
  const frameRates = availableFrameRates(caps).map((rate) => ({
    value: rate,
    label: `${rate}`,
  }));

  return (
    <div className="bc-settings">
      <div className="bc-settings-header">
        <span>Camera &amp; quality</span>
        <IconButton size="small" onClick={onClose} aria-label="Close settings">
          <Close />
        </IconButton>
      </div>

      <Choice
        label="Channel"
        hint={
          live
            ? "stop broadcasting to change"
            : "● = another phone is on it; TVs pick the channel to show"
        }
        value={settings.channel}
        options={channelOptions}
        disabled={live}
        onChange={(value) => onChange("channel", value)}
      />
      {cameraCount !== 1 && (
        <Choice
          label="Camera"
          value={settings.facingMode}
          options={FACING_MODES}
          onChange={(value) => onChange("facingMode", value)}
        />
      )}
      <Choice
        label="Orientation"
        hint="shape of the video sent to the TV"
        value={settings.orientation}
        options={ORIENTATIONS}
        onChange={(value) => onChange("orientation", value)}
      />
      <Choice
        label="Resolution"
        value={settings.resolution}
        options={resolutions}
        onChange={(value) => onChange("resolution", value)}
      />
      <Choice
        label="Frame rate"
        hint="fps"
        value={settings.frameRate}
        options={frameRates}
        onChange={(value) => onChange("frameRate", value)}
      />
      {supportsSenderParameters && (
        <Choice
          label="Max bitrate"
          hint="lower = less Wi-Fi, softer picture"
          value={settings.maxBitrate}
          options={BITRATES}
          onChange={(value) => onChange("maxBitrate", value)}
        />
      )}
      {(supportsSenderParameters || supportsContentHint) && (
        <Choice
          label="Prefer"
          hint="what to keep when bandwidth is tight"
          value={settings.motion}
          options={MOTION_MODES}
          onChange={(value) => onChange("motion", value)}
        />
      )}
      {supportsWakeLock && (
        <FormControlLabel
          className="bc-setting-switch"
          labelPlacement="start"
          control={
            <Switch
              checked={settings.keepAwake}
              onChange={(event) => onChange("keepAwake", event.target.checked)}
            />
          }
          label="Keep screen awake while live"
        />
      )}
    </div>
  );
}

export default BroadcastSettings;
