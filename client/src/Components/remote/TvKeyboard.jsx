import React, { useRef, useState } from "react";
import { Alert, Button, CircularProgress, Drawer, TextField } from "@mui/material";
import {
  BackspaceOutlined,
  KeyboardReturnRounded,
  SendRounded,
} from "@mui/icons-material";
import { useServer } from "../../context/ServerContext";
import { tvApi } from "../../tvs/api";

const HINTS = {
  samsung:
    "Only works while the TV's on-screen keyboard is open: pick a text box on the TV first. What you send fills that box.",
  android:
    "Pick a text box on the TV first. Plain letters, numbers and symbols only (no accents or emoji).",
};
const DEFAULT_HINT = "Pick a text box on the TV first, then type here and tap Send.";

// Bottom sheet: type on the phone, send it to the TV's text box. Far
// quicker than steering the TV's on-screen keyboard with arrow keys.
function TvKeyboard({ target, onClose }) {
  const { apiBase } = useServer();
  const field = useRef(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keys = new Set(target.textKeys ?? []);

  const post = async (body) => {
    setBusy(true);
    setError("");
    try {
      await tvApi(apiBase, `/${encodeURIComponent(target.id)}/text`, { method: "POST", body });
      return true;
    } catch (problem) {
      setError(problem.message);
      return false;
    } finally {
      setBusy(false);
      // Keeps the phone's keyboard up for the next piece.
      field.current?.focus();
    }
  };

  const send = async (event) => {
    event.preventDefault();
    if (!text || busy) return;
    if (await post({ text })) setText("");
  };

  return (
    <Drawer
      anchor="bottom"
      open
      onClose={onClose}
      slotProps={{ paper: { className: "tvc-sheet" } }}
    >
      <div className="tvc-sheet__grip" aria-hidden="true" />
      <h2 className="tvc-sheet__title">Type on {target.name}</h2>
      <form className="tvc-keyboard" onSubmit={send}>
        <TextField
          inputRef={field}
          autoFocus
          fullWidth
          size="small"
          label="Text to send"
          value={text}
          onChange={(event) => setText(event.target.value)}
          slotProps={{
            htmlInput: {
              maxLength: 500,
              enterKeyHint: "send",
              autoCapitalize: "none",
              autoCorrect: "off",
              spellCheck: false,
            },
          }}
        />
        <div className="tvc-actions">
          {keys.has("backspace") && (
            <Button
              disabled={busy}
              startIcon={<BackspaceOutlined />}
              onClick={() => post({ key: "backspace" })}
            >
              Delete
            </Button>
          )}
          {keys.has("enter") && (
            <Button
              disabled={busy}
              startIcon={<KeyboardReturnRounded />}
              onClick={() => post({ key: "enter" })}
            >
              Enter
            </Button>
          )}
          <span className="tvc-grow" />
          <Button
            type="submit"
            variant="contained"
            disabled={!text || busy}
            startIcon={busy ? <CircularProgress size={16} /> : <SendRounded />}
          >
            Send
          </Button>
        </div>
        {error && <Alert severity="error">{error}</Alert>}
        <p className="tvc-hint">{HINTS[target.type] ?? DEFAULT_HINT}</p>
      </form>
    </Drawer>
  );
}

export default TvKeyboard;
