import React, { useMemo } from "react";
import qrcode from "qrcode-generator";

// A QR code for `text`, drawn as an SVG so it stays sharp at any size.
// Dark squares on white with a quiet border, which is what phone cameras
// read most reliably (also on a dark page).
function QrCode({ text, size = 160, label }) {
  const { count, path } = useMemo(() => {
    const code = qrcode(0, "M");
    code.addData(text);
    code.make();
    const modules = code.getModuleCount();
    let d = "";
    for (let row = 0; row < modules; row += 1) {
      for (let column = 0; column < modules; column += 1) {
        if (code.isDark(row, column)) d += `M${column} ${row}h1v1h-1z`;
      }
    }
    return { count: modules, path: d };
  }, [text]);

  const quiet = 3;
  return (
    <svg
      className="qr-code"
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${count + quiet * 2} ${count + quiet * 2}`}
      role="img"
      aria-label={label || "QR code"}
      shapeRendering="crispEdges"
    >
      <rect x={-quiet} y={-quiet} width={count + quiet * 2} height={count + quiet * 2} fill="#fff" rx="1.5" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export default QrCode;
