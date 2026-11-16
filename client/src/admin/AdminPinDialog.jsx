import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import {
  adminSnapshot,
  closeAdminPrompt,
  registerPromptHost,
  subscribeAdmin,
  unlockAdmin,
} from "./adminStore";
import PinField from "./PinField";

function PinPrompt({ base }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!pin || busy) return;
    setBusy(true);
    setError("");
    try {
      await unlockAdmin(base, pin);
      closeAdminPrompt(true);
    } catch (problem) {
      setError(problem.message);
      setPin("");
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={() => closeAdminPrompt(false)} fullWidth maxWidth="xs">
      <DialogTitle>Admin PIN</DialogTitle>
      <DialogContent>
        <p style={{ margin: "0 0 16px", color: "var(--tvh-text-muted)" }}>
          Changing the setup needs the admin PIN. This phone then stays
          unlocked for 12 hours.
        </p>
        <PinField
          autoFocus
          label="PIN"
          value={pin}
          onChange={setPin}
          onEnter={submit}
          disabled={busy}
        />
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => closeAdminPrompt(false)}>Cancel</Button>
        <Button variant="contained" onClick={submit} disabled={!pin || busy}>
          Unlock
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Mounted once (App.jsx). Opens whenever adminFetch needs the PIN.
function AdminPinDialog() {
  const { prompt } = useSyncExternalStore(subscribeAdmin, adminSnapshot);
  useEffect(() => registerPromptHost(), []);
  // A fresh PinPrompt per request, so the field starts empty each time.
  return prompt ? <PinPrompt base={prompt.base} /> : null;
}

export default AdminPinDialog;
