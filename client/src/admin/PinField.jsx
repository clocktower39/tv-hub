import React from "react";
import { TextField } from "@mui/material";

// A 4–8 digit PIN: number pad on phones, dots instead of digits.
function PinField({ value, onChange, onEnter, ...props }) {
  return (
    <TextField
      fullWidth
      type="password"
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 8))}
      onKeyDown={(event) => {
        if (event.key === "Enter") onEnter?.();
      }}
      slotProps={{
        htmlInput: {
          inputMode: "numeric",
          pattern: "[0-9]*",
          maxLength: 8,
          // Not a login: keep password managers from offering to save it.
          autoComplete: "off",
        },
      }}
      {...props}
    />
  );
}

export default PinField;
