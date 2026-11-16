import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import process from "node:process";

// The phone's camera (getUserMedia) only works on HTTPS, and an HTTPS page
// can't call an http:// server. So Vite serves the app over HTTPS with a
// self-signed certificate and proxies the API and Socket.IO to the Node server,
// keeping everything on one origin.
const target = process.env.TV_SERVER_URL || "http://localhost:8000";

// When the browser goes away mid-response, close the request to the server
// too. Without this the proxy keeps long responses (the Pi camera's MJPEG
// stream) open forever, so the server thinks someone is still watching and
// never releases the camera.
function closeUpstreamWithClient(proxyServer) {
  proxyServer.on("proxyReq", (proxyReq, req, res) => {
    res.on("close", () => {
      if (!res.writableEnded) proxyReq.destroy();
    });
  });
}

// xfwd adds the phone's address as X-Forwarded-For, so the server can count
// wrong admin PINs and screen pairing codes per phone instead of seeing every request come from here.
const proxy = {
  "/api": { target, changeOrigin: true, xfwd: true, configure: closeUpstreamWithClient },
  "/socket.io": { target, changeOrigin: true, ws: true, xfwd: true },
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), basicSsl()],
  server: {
    host: true,
    allowedHosts: ["pi.local"],
    proxy,
  },
  preview: {
    host: true,
    allowedHosts: ["pi.local"],
    proxy,
  },
});
