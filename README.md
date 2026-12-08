# Channels Launcher

A web page for your [Channels DVR](https://getchannels.com): the live guide and your recordings, where **Play** opens
the stream in a player on your computer (VLC, IINA, mpv) instead of a browser player. The player gets the DVR's
original stream, so the DVR doesn't transcode anything, and video never passes through this app.

It runs on Mac, Windows and Linux browsers. The app itself is a small Node server with no packages; run it on any
machine that can reach the DVR, in Docker or straight from Node.

## Run it

**Docker / Portainer:** deploy `docker-compose.yml` (Portainer: Stacks → Add stack → Web editor), then open
`http://<server-ip>:8190`. Set `DVR_ADDRESS` to your DVR (e.g. `192.168.1.50:8089`), or enter it in the page. Finding
the DVR on its own needs the host's network (`network_mode: host`, Linux only).

**Node 20 or newer:**

```
node server.js 192.168.1.50:8089
```

then open http://localhost:8190. Leave out the address and the page looks for the DVR on your network, or asks.
Add `--host 0.0.0.0` to open it from other computers too.

## Playing

Choose how **Play** works in the **Play in** menu. The choices depend on the device, and each browser remembers its
own.

| Play in | On | What happens | Set up once |
|---|---|---|---|
| Generic playlist (.m3u) | Mac, Windows, Linux | The browser saves a small `.m3u` file and your player (VLC, IINA, mpv, Celluloid…) opens it | Make your player the app for `.m3u` files (a Mac gives them to the Music app at first), and tell the browser to open them (Chrome: *Always open files of this type* on the first download; Firefox: *Do this automatically for files like this*). Safari always leaves them in Downloads |
| VLC playlist (.xspf) | Mac, Windows, Linux | The browser saves a small `.xspf` file, VLC's own format, which opens in VLC | Install VLC, and tell the browser to open the files as above |
| IINA | Mac | Opens the stream straight in IINA | Install IINA; the browser asks once whether to open it |
| VLC app | iPhone, iPad, Android | Opens the stream in the VLC app | Install VLC |
| Copy stream address | all | Copies the address in one click, to paste into any player | None |

The page shows a short tip the first time you choose each one, and **Help** (the ? button) has the setup for the
device you're on: the steps for each way to play, with commands to paste where a setting can be scripted (making VLC
or IINA the app for `.m3u` files on a Mac, VLC for playlists on Linux, and VLC's demuxer setting below). Settings
has the same Play in choice, IINA full screen, how many hours the guide shows, and the DVR.

Stream links (`.strmlnk` imports, which point at a streaming service) show with their service's badge, and Play
opens the service's page, as the Channels apps do.

The channel list, logos and stream addresses come from the DVR's own channel playlist (`/devices/ANY/channels.m3u`):
the channels it offers for playback, with a sign-in token in the address when your DVR uses one. Recordings play
from `/dvr/files/<id>/stream.mpg`. **Resume** starts where you left off in IINA, and in VLC once it's set to read
these streams with its FFmpeg demuxer (Preferences → Show All → Input / Codecs → Demuxers → Demux module → FFmpeg
demuxer). VLC's usual reader can't tell a recording's length over the network, so without that setting it starts at
the beginning and can't seek. Other players start at the beginning.

Virtual channels play too. The DVR streams a virtual channel itself only to the Channels apps, so Play opens the
recording it's airing, from the point its schedule has reached (skipping the commercials the schedule cuts out).

## How it works

- `server.js` serves the page, reads the channel playlist, guide and recordings from the DVR (the page can't read
  them itself: the DVR doesn't allow that from other sites), and writes the playlist files and links.
- Artwork loads straight from the URLs in the DVR's listings. Channel logos load through this app (only logos the DVR
  lists, kept for a day) so the page can measure them: dark logos, which would vanish on the dark guide, get a light
  treatment, and transparent padding is trimmed, as in Channels Lineup. A logo the app can't fetch loads straight
  from its URL instead, as it is.
- `src/index.html` is the whole page: no build step, nothing loaded from the internet.
- `src/dvr_io.js` is shared with [Channels Lineup](https://github.com/orangator96/channels-lineup): the DVR address
  rules, requests and plain-English errors.
- The chosen DVR address is saved in `launcher_config.json` in `DATA_DIR` (`/data` in Docker).

## Tests

```
npm test
```

runs unit checks and the app against a pretend DVR (`tests/mock_dvr.js`). To look at the page without a DVR:
`node tests/mock_dvr.js 18089` and `node server.js localhost:18089`.
