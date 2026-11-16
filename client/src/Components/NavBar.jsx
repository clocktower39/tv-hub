import React from "react";
import { Link, useLocation } from "react-router-dom";
import {
  SettingsRounded,
  SettingsRemoteRounded,
  VideocamRounded,
  LiveTvRounded,
  ConnectedTvRounded,
} from "@mui/icons-material";
import { useBroadcastLive } from "../broadcast/liveStatus";
import "./NavBar.css";

const links = [
  { to: "/", label: "Remote", icon: <SettingsRemoteRounded /> },
  { to: "/broadcast", label: "Broadcast", icon: <VideocamRounded /> },
  { to: "/watch", label: "Watch", icon: <LiveTvRounded /> },
  { to: "/screens", label: "Screens", icon: <ConnectedTvRounded /> },
  { to: "/settings", label: "Settings", icon: <SettingsRounded /> },
];

// A floating pill of tabs. The current tab widens to show its name; the
// Broadcast tab turns red ("Live") while this phone is broadcasting.
function NavBar() {
  const { pathname } = useLocation();
  const live = useBroadcastLive();
  // The watch page is a full-screen player for the TV.
  if (pathname.startsWith("/watch")) return null;

  // System status and Clips are reached from Settings, so they keep that
  // tab lit.
  const section = /^\/(status|clips)/.test(pathname) ? "/settings" : pathname;
  const current =
    links.find((link) => link.to !== "/" && section.startsWith(link.to))
      ?.to ?? "/";

  return (
    <nav className="pillnav" aria-label="Main">
      <div className="pillnav__bar">
        {links.map((link) => {
          const active = link.to === current;
          const isLive = live && link.to === "/broadcast";
          return (
            <Link
              key={link.to}
              to={link.to}
              className={`pillnav__tab${active ? " pillnav__tab--active" : ""}${
                isLive ? " pillnav__tab--live" : ""
              }`}
              aria-current={active ? "page" : undefined}
              aria-label={isLive ? `${link.label} (live)` : link.label}
            >
              <span className="pillnav__icon" aria-hidden="true">
                {link.icon}
                {isLive && <span className="pillnav__dot" />}
              </span>
              <span className="pillnav__label">{isLive ? "Live" : link.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export default NavBar;
