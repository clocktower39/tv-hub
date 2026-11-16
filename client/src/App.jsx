import React, { useState } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import NavBar from "./Components/NavBar";
import ControllerPage from "./pages/ControllerPage";
import SettingsPage from "./pages/SettingsPage";
import BroadcastPage from "./pages/BroadcastPage";
import WatchPage from "./pages/WatchPage";
import ScreensPage from "./pages/ScreensPage";
import BroadcastMini from "./broadcast/BroadcastMini";
import StatusPage from "./pages/StatusPage";
import ClipsPage from "./clips/ClipsPage";
import AdminPinDialog from "./admin/AdminPinDialog";
import "./App.css";

function App() {
  const { pathname } = useLocation();
  const onBroadcast = pathname.startsWith("/broadcast");
  // The Broadcast page stays mounted (just hidden) once opened, so switching
  // to another tab, e.g. Screens to adjust a TV, doesn't end the broadcast.
  const [broadcastOpened, setBroadcastOpened] = useState(onBroadcast);
  if (onBroadcast && !broadcastOpened) setBroadcastOpened(true);

  return (
    <div className="app-shell">
      <NavBar />
      <Routes>
        <Route path="/" element={<ControllerPage />} />
        {/* The old Camera tab now lives in Watch as a video source. */}
        <Route path="/stream" element={<Navigate to="/watch" replace />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/broadcast" element={null} />
        <Route path="/watch" element={<WatchPage />} />
        <Route path="/screens" element={<ScreensPage />} />
        <Route path="/status" element={<StatusPage />} />
        <Route path="/clips" element={<ClipsPage />} />
      </Routes>
      {broadcastOpened && (
        <div style={{ display: onBroadcast ? "contents" : "none" }}>
          <BroadcastPage visible={onBroadcast} />
        </div>
      )}
      <BroadcastMini />
      {/* Asks for the admin PIN when a change needs it (see admin/). */}
      <AdminPinDialog />
    </div>
  );
}

export default App;
