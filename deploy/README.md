# Running TV Hub on the Pi

## Pi hotspot (when the venue Wi-Fi is weak)

The Pi's built-in Wi-Fi can be its own access point. Phones join the Pi's
network and stream straight to it, so video makes one short hop to the
Pi instead of going through the venue's router. Show `/watch` on the
Pi's own screen (the TV on its HDMI port) for the best result.

```sh
sudo deploy/hotspot.sh
```

It prints the network name, password and address to open on the phones
(`https://10.42.0.1:5173`, or port 4173 for `yarn start`). It starts again by
itself after a reboot. Turn it off with `sudo deploy/hotspot.sh off`.

Things to know:

- **5 GHz is the default** (`HOTSPOT_BAND=a`): much faster and less crowded
  than 2.4 GHz. It needs the Wi-Fi country set
  (`sudo raspi-config nonint do_wifi_country US`). A Pi 3 Model B (not B+)
  only has 2.4 GHz: run with `HOTSPOT_BAND=bg`.
- **No internet on the hotspot.** The Pi's only Wi-Fi radio is busy being the
  access point, and TV Hub doesn't need the internet. Phones may say "No
  internet connection": on Android tap *Stay connected* / *Keep Wi-Fi*; an
  iPhone stays joined and uses mobile data for everything else.
  To keep internet on the Pi as well, plug in a USB Wi-Fi adapter and use one
  radio for each job (`HOTSPOT_IFACE` picks the hotspot's).
- **Range.** Keep the Pi in the open and up high, near where the phones film.
  The Pi's antenna is small; a metal case or a spot behind the TV cuts the
  range a lot.
- **Several phones at once.** Each phone broadcasts on its own channel (1–4),
  and a phone only sends video while some TV is watching its channel. Two or
  three phones at 2.5–5 Mbps each are fine on 5 GHz. Set *Max bitrate* in the
  phone's camera settings if the picture stutters.
- **Phone remote.** The Watch screen shows the TV's name and a 4-digit code
  in its top-right corner. A phone on the *Screens* tab enters that code once
  to control that TV. *Settings → New code* on the TV unpairs every phone.
- The TURN relay below isn't needed on the hotspot, since every device is on
  the Pi's own network.

## Smart TVs (Samsung, LG, Roku, Android / Google TV)

Besides HDMI-CEC, the Remote tab can drive smart TVs over the network,
list their apps and open them, and run custom shortcut buttons. Tap the
TV name at the top of the Remote tab, then **Add or manage smart TVs**:
TV Hub scans the network (the TV must be on, on the same network as the
Pi), or you can add one by IP address. TVs, pairings and shortcuts are
saved on the Pi in `server/data/tvs.json`, so every phone shares them.

| TV | Pairing | Turning it on | Apps |
| --- | --- | --- | --- |
| Samsung (2016+) | Tap **Pair**, then **Allow** on the TV | Wake-on-LAN; turn on *Settings → General → Network → Expert settings → Power on with mobile* | Opening works without pairing. 2016–2020 TVs list every app; newer ones (like a 2025 Crystal UHD) only report well-known apps, so add others as a shortcut by app ID |
| LG webOS | Tap **Pair**, accept on the TV | Wake-on-LAN; turn on *Turn on via Wi-Fi* / *Mobile TV on* | Every app, with icons |
| Roku | None. Set *Settings → System → Advanced system settings → Control by mobile apps* to **Permissive** | Works from standby | Every channel, with icons |
| Android / Google TV | `sudo apt install -y adb` on the Pi, turn on *Developer options → Network debugging* on the TV, tap **Pair**, then allow (tick "Always allow") | Wakes from standby | Every launcher app, named from its package |

Tips:

- Give each TV a fixed IP address in the router (DHCP reservation), or
  TV Hub loses it when the address changes. If it does, edit the TV in
  the manager or remove and re-add it.
- On the Pi hotspot, TVs need to join the hotspot network to be found.
- Shortcut buttons run on the Pi, step by step: e.g. *Power on → Wait 5 s
  → Open Spotify*. The **Apps** tab's pin icon makes a one-tap shortcut.
- Keys a TV doesn't have are greyed out on the remote.

### Typing, web pages and timed buttons

| TV | Keyboard | Open a web page |
| --- | --- | --- |
| Samsung | Yes, once paired, and only while the TV's on-screen keyboard is open (pick a text box on the TV first) | Yes, once paired (opens the TV's *Internet* app) |
| LG webOS | Yes, with Delete and Enter | Yes |
| Roku | Yes, with Delete and Enter | No (a Roku has no web browser) |
| Android / Google TV | Yes, plain letters, numbers and symbols only (no accents or emoji) | Yes, if a browser app is installed on the TV |
| HDMI-CEC | No | No |

- **Keyboard** (the chip in front of the shortcuts): type on the phone
  and tap **Send** instead of steering the TV's on-screen keyboard.
- **Open TV Hub on this TV** (under the app list on the **Apps** tab)
  sends the TV's browser to this TV Hub's Watch page, so a smart TV can be
  a TV Hub screen without a Pi on its HDMI port. The TV gets the address
  the phone is using; if that is `localhost` or a name like `pi.local`
  (many TVs can't look those up), the Pi swaps in its own address on the
  TV's network. TV Hub is served over HTTPS with a self-signed certificate,
  so the TV's browser warns the first time: choose to continue. A shortcut
  step **Open web page** does the same for any address.
- **Schedules** (at the bottom of *Edit shortcuts*) run a saved button at
  a time of day on chosen weekdays, e.g. *Power on → Wait 5 s → Open TV
  Hub* at 08:00 on weekdays. They run on the Pi even when no phone is
  around. A time that passes while the Pi is off is skipped.

**Schedules follow the Pi's clock.** A Pi has no clock battery and sets
its time from the internet, so on its own hotspot (no internet) the clock
can be hours or years off after a power cut. The schedule list shows what
the Pi thinks the time is and warns when it differs from the phone's.
Check it with `timedatectl`; set it by hand with
`sudo timedatectl set-ntp false && sudo timedatectl set-time "2026-01-31 18:30:00"`,
set the time zone with `sudo timedatectl set-timezone Europe/Amsterdam`,
or fit a clock battery (the Pi 5 has a connector for one; older Pis take
an RTC add-on board).

## Network cameras (RTSP)

IP cameras on the same network can be shown on any TV, with the same delay
and replay as a phone broadcast. The Pi needs ffmpeg:

```sh
sudo apt install -y ffmpeg
```

Then, on a phone: **Screens → Cameras → Add**.

- **Found on the network:** cameras that speak ONVIF are listed by themselves
  (some need ONVIF turned on in their own settings first). Tap **Add** and
  enter the camera's user name and password; TV Hub asks the camera for its
  stream address.
- **By address:** any camera with an RTSP address, e.g.
  `rtsp://192.168.1.50:554/stream1`. The part after the IP address differs by
  brand (Amcrest / Dahua: `/cam/realmonitor?channel=1&subtype=0`, Hikvision:
  `/Streaming/Channels/101`, Reolink: `/h264Preview_01_main`, Tapo:
  `/stream1`).
- **Test** shows what the camera sends. **H.264** is passed straight on to the
  TVs, which costs the Pi almost nothing, so several cameras are fine.
  **H.265** has to be re-encoded on the Pi (heavy, and limited to 720p):
  switch the camera to H.264 in its own settings if you can.

To show a camera, pick it on the TV's Watch screen (the source button) or from
a phone under **Screens**.

**Multi-view** puts two to four pictures side by side on one TV: phone
channels, cameras and the Pi camera in any mix. Turn it on from the TV's
Watch screen (**Multi-view**) or from a phone under **Screens**. It is live
only; delay and replay come back when the TV shows one picture. Click a
picture on the TV to show it on its own. Cameras with a second, smaller
stream use that one in multi-view, which is lighter on the TV.

### Moving a camera (pan / tilt / zoom)

Cameras that can turn or zoom, and that speak **ONVIF PTZ**, can be moved
from a phone: hold an arrow (or the zoom buttons) and the camera moves until
you let go. To see whether a camera can, tap **Move** on it under
**Screens → Cameras → Manage**; the pad for trying it appears there.

- ONVIF often has to be turned on in the camera's own settings first, and
  some brands want a separate ONVIF user. TV Hub logs in with the user name
  and password saved for the camera.
- Cameras added from **Found on the network** are asked at the ONVIF address
  the scan found. Cameras added **by address** are asked at
  `http://<camera's IP>/onvif/device_service`. If a camera answers ONVIF on
  another port, list the ports to try in `server/.env`, e.g.
  `CAMERA_ONVIF_PORTS=80,2020,8899`, and restart TV Hub.
- The answer is remembered. After turning ONVIF on in the camera (or changing
  its address or login), tap **Move** again to ask afresh.
- A camera with no motor (most fixed cameras) says "This camera can't move."
- The camera stops by itself about half a second after the last request, so
  a phone that drops off the Wi-Fi mid-move can't leave it turning.
- Moving a camera isn't behind the admin PIN: like the remote's keys, anyone
  on the network who can open TV Hub can do it.

Tips:

- Give each camera a fixed IP address in the router, so its address doesn't
  change.
- Camera logins are saved on the Pi in `server/data/cameras.json` (readable
  only by the user TV Hub runs as) and are never sent to phones.
- The picture is about a second behind the camera. For a tighter mirror, lower
  the camera's "I-frame interval" (keyframe interval) to 1 second.

## Coaching tools on the TV

All of these are run from a phone under **Screens**, for the TV it is paired
with.

- **Pairing by QR code:** a TV with no picture yet (and any TV no phone has
  paired with) shows a QR code under its name. Scanning it opens TV Hub on
  the phone already paired with that TV; the 4-digit code still works too.
  **New code** in the TV's settings menu makes old QR codes stop working.
- **Timer:** a countdown (1:00, 1:30, 2:30, 5:00, or ±15 s) or a stopwatch at
  the top of the TV. The last ten seconds turn red and it shows TIME at zero.
- **Scoreboard:** two names and scores at the bottom of the TV.
- **Slow motion:** replay at half or quarter speed, and step a frame at a time
  (on the TV's own keyboard: `S` for speed, `,` and `.` for frames). A delay
  always runs at full speed.
- **Draw on the picture:** the TV pauses and sends the phone a still; lines
  drawn on it with a finger appear on the TV, and go away when it plays
  again.
- **Save a clip:** the last 15, 30 or 60 seconds of what the TV is showing
  go to the Pi's clip library (see below). The TV then shows a QR code for
  the clip for half a minute, so an athlete can scan it and watch on their
  own phone.
- **Compare with a clip:** a saved clip plays on a loop beside the TV's own
  picture, which keeps its delay and replay.

## Clips and recording on the Pi

**Settings → Saved clips** (`/clips`) lists the videos kept on the Pi. Any
phone on the Wi-Fi can play one, download it, rename it, or share it: the
**QR code** button shows a code another phone can scan to open that clip
(the link looks like `https://<the Pi>/clips?clip=<id>` and only works on
the same network). Saving and renaming are open to everyone; deleting asks
for the admin PIN when one is set.

### What is stored where

Everything is under `server/data/` (or `TVHUB_DATA_DIR` when set):

| Folder | What | How big |
| --- | --- | --- |
| `clips/` | One `.webm` or `.mp4` per clip, named by its id, plus `index.json` with the names. | Up to `CLIPS_MAX_GB` |
| `recordings/<camera id>/` | The last few minutes of each camera with **Keep recording on the Pi** on, as 2-second `.ts` files. | See below |

If `index.json` is lost, the videos are listed again at the next start as
"Recovered clip".

### Limits

Set these in `server/.env` and restart TV Hub to change them.

| Variable | Default | Meaning |
| --- | --- | --- |
| `CLIPS_MAX_GB` | `8` | Size of the whole clip library. When a new clip doesn't fit, the oldest clips are deleted to make room (the phone that saved is told). |
| `CLIPS_MAX_CLIP_MB` | `300` | Largest single clip. |
| `CLIPS_MIN_FREE_MB` | `500` | No clip is saved while the disk has less free space than this. |
| `CAMERA_RECORD_MINUTES` | `10` | How much of each recorded camera is kept (1 to 120). |
| `CAMERA_RECORD_MIN_FREE_MB` | `300` | Camera recording pauses while the disk has less free space than this. |

So the library never grows past `CLIPS_MAX_GB`, and nothing is written to
an almost-full disk. Download the clips worth keeping: old ones go when
room is needed.

### Recording a camera

**Screens → Cameras**, then **Keep recording on the Pi** on a camera (asks
for the admin PIN when one is set). The Pi then keeps that camera's last
`CAMERA_RECORD_MINUTES` minutes all the time, whether or not a TV shows it,
and **Settings → Saved clips → Save from a camera** saves the last 15, 30
or 60 seconds as a clip. The button takes a couple of seconds: the clip
runs up to the moment it was pressed.

What it costs:

- **A second connection to the camera**, next to the one the TVs use. Most
  cameras allow several; a few cheap ones allow only one or two.
- **Disk:** the video is stored as the camera sends it, so it depends on the
  camera's bitrate: megabits per second × 7.5 = MB per minute. A 4 Mbit/s
  camera takes about 30 MB per minute, 300 MB for 10 minutes; an 8 Mbit/s
  one twice that. The camera list shows the real number once recording
  runs. Multiply by the number of recorded cameras and leave that much free.
- **SD card wear:** recording writes all day. A good "high endurance" card
  or an SSD lasts much longer than a cheap card.
- Almost no processor time: nothing is re-encoded.

Good to know:

- H.264 and H.265 cameras are both recorded as they are. Clips from H.265
  cameras play on iPhones and most recent phones, but not in every browser
  (Firefox, some Android phones); they can always be downloaded. Other
  formats (MJPEG) can't be recorded, and the camera list says so.
- Set the camera's "I-frame interval" (keyframe interval) to 1 or 2
  seconds. Clips are cut at keyframes, so with long intervals a clip can
  start or stop several seconds off.
- When a camera drops out, recording starts again by itself; **Settings →
  System status** shows each camera's recording state.
- Recordings of a camera are deleted when its switch is turned off, its
  address or login changes, or it is removed. They survive a restart of TV
  Hub.

### Copying clips off the Pi

One at a time: **Download** on the Clips page. All at once, from a computer
on the same network:

```sh
# every clip, into ./clips (run on your computer)
rsync -av --include='*.mp4' --include='*.webm' --exclude='*' \
  pi@pi.local:tv-hub/server/data/clips/ ./clips/
# or
scp 'pi@pi.local:tv-hub/server/data/clips/*.mp4' .
```

(Use your own user name, host and the folder TV Hub is installed in.) The
files are named by id; `index.json` in the same folder has each clip's name,
source and time. To free space by hand, delete clips on the Clips page, or
stop TV Hub, delete files from `clips/` and start it again (the list follows
the folder).

## Admin PIN (optional)

Out of the box anyone on the Wi-Fi can add or remove smart TVs and edit
the remote's buttons. To stop that, set a PIN under **Settings → Admin
PIN** (4 to 8 digits). After that, adding, pairing, renaming and removing
smart TVs, scanning for them and editing shortcut buttons ask for the PIN.
Pressing keys, opening apps and running shortcuts stay open to everyone.

- A phone that entered the PIN stays unlocked for 12 hours, or until the
  server restarts, the PIN changes, or you tap **Lock** in Settings.
- Five wrong PINs in a minute (20 in an hour) lock that phone out for a
  while; other phones aren't affected.
- Only a salted hash of the PIN is saved, in `server/data/admin.json`.
- It keeps guests from changing the setup; it isn't strong security. The
  certificate is self-signed and a short PIN can be guessed in time.

**Forgot the PIN?** On the Pi, delete the file and restart TV Hub:

```sh
rm server/data/admin.json
```

(With `TVHUB_DATA_DIR` set, the file is in that folder instead.) TV Hub
starts with no PIN, and saved TVs and buttons are untouched.

## System status

**Settings → System status** (`/status`) shows how the Pi is doing in plain
words: temperature, power supply (under-voltage and throttling, from
`vcgencmd`), processor, memory and storage, the HDMI-CEC link, the Pi
camera, which channels are live and who's watching, the screens showing
Watch, and the saved smart TVs. It refreshes every few seconds. The page
only reports what the server already knows: a smart TV shows the state from
the last time a remote checked it, so looking at this page never wakes a TV.

The same data is at `GET /api/health` for scripts:

```sh
curl -sk https://localhost:5173/api/health
```

## Install as an app (home screen)

TV Hub has an app icon and opens without browser bars when started from the
home screen. What you get depends on the phone, because the Pi serves the
page over HTTPS with a **self-signed certificate** (ports 5173 / 4173) and
browsers only fully install apps from sites whose certificate they trust:

| Device | What to do | What you get |
| --- | --- | --- |
| iPhone / iPad (Safari) | Share → **Add to Home Screen** | A home-screen app that opens full screen, without Safari's bars |
| Android (Chrome) | ⋮ → **Add to Home screen** | A shortcut with the TV Hub icon that opens in a Chrome tab. Chrome doesn't offer **Install app** for a site with a certificate warning (and on the hotspot, with no internet, it couldn't build the app anyway) |
| Desktop Chrome / Edge | Nothing to install | No install button, for the same certificate reason; bookmark the page |

Notes:

- Open the page in the browser first and accept the certificate warning,
  then add it to the home screen.
- If the iPhone app opens to a certificate warning or a blank page, open
  the address in Safari again, accept the certificate and re-add it. Vite
  makes a new certificate now and then, and the phone has to accept the
  new one.
- A real **Install** on Android needs a certificate the phone trusts (for
  example your own certificate authority, made with `mkcert` and installed
  on each phone, given to Vite instead of the self-signed one). That isn't
  set up here.
- There is deliberately no service worker, so nothing works offline:
  browsers refuse to register one over an untrusted certificate, and every
  page needs the Pi anyway. It also means a phone never shows an old
  version of the app.
- The icons are made from `client/public/icons/*.svg` by
  `client/scripts/make-icons.sh` (needs `rsvg-convert`).

## Pi camera module

Browsers can't open a Pi camera module directly: Raspberry Pi OS runs it
through libcamera, and browsers only list USB-style (UVC) webcams. So the
Broadcast page on the Pi won't find it. Instead, TV Hub's server runs
`rpicam-vid` itself and streams the picture to the Watch page, where delay
and replay work just like with a phone.

1. Install the camera tools (already there on most Raspberry Pi OS images):

   ```sh
   sudo apt install -y rpicam-apps
   ```

2. Restart TV Hub, then check everything in one go:

   ```sh
   deploy/check-camera.sh
   ```

3. On the TV's Watch screen pick **Source → Pi camera** (or tap *Pi camera*
   on a phone's Screens tab).

The camera only runs while some screen shows it, and stops a few seconds
after. Close `rpicam-hello` and other camera apps first: only one program can
use the camera at a time.

Settings go in `server/.env`:

| Variable | Default | |
| --- | --- | --- |
| `PICAM_WIDTH` / `PICAM_HEIGHT` | 1280 / 720 | picture size |
| `PICAM_FPS` | 30 | frame rate |
| `PICAM_QUALITY` | 80 | JPEG quality, 1–100 |
| `PICAM_ARGS` | | extra `rpicam-vid` options, e.g. `--hflip --vflip` for an upside-down camera |

Other TVs on the network can show the Pi camera too, but it's sent as a
series of JPEGs (about 10–20 Mbps at 720p), so over Wi-Fi it's best kept to
the Pi's own screen. Lower `PICAM_QUALITY` or the size if another TV needs
it.

## TURN relay (coturn)

Phones and TVs normally connect to each other directly. On some networks they
can't: a desktop wired into another subnet, guest Wi-Fi that isolates devices,
or a browser (often Firefox on Windows or Linux) that can't resolve the other
side's hidden `.local` address. Firefox then reports
`WebRTC: ICE failed, add a TURN server`.

A TURN relay on the Pi fixes that: when a direct connection fails, video goes
phone → Pi → TV instead. Devices that can connect directly still do. The relay
only forwards packets to addresses on the local network (see
`coturn/turnserver.conf`), and the video stays end-to-end encrypted.

### Set up

1. Install coturn:

   ```sh
   sudo apt install -y coturn
   ```

2. Make a secret and install the config with it:

   ```sh
   SECRET=$(openssl rand -hex 32)
   sed "s/^static-auth-secret=.*/static-auth-secret=$SECRET/" \
     deploy/coturn/turnserver.conf | sudo tee /etc/turnserver.conf >/dev/null
   echo "TURN_SECRET=$SECRET" >> server/.env
   ```

   `server/.env` is git-ignored. The app server reads `TURN_SECRET` and hands
   out short-lived credentials made from it at `GET /api/ice`.

3. Enable and start coturn:

   ```sh
   # Older Debian packages only start coturn when this line is uncommented.
   sudo sed -i 's/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null
   sudo systemctl enable --now coturn
   sudo systemctl status coturn --no-pager | head -5
   ```

4. Restart the app (stop it with Ctrl-C, then `npx yarn@1.22.22 dev` or
   `npx yarn@1.22.22 start` again) so the server picks up `TURN_SECRET`.

5. Check: `curl -sk https://localhost:5173/api/ice` (or port 4173 for
   `start`) should print a `turn` object with a username and credential.
   `{"turn":null}` means the server didn't see `TURN_SECRET`.

If the Pi runs a firewall (`ufw`), allow the relay ports:

```sh
sudo ufw allow 3478/udp
sudo ufw allow 3478/tcp
sudo ufw allow 49160:49200/udp
```

The relay address is the host the page was opened with (`https://<pi-ip>:…`),
so nothing changes when the Pi moves to another network.
