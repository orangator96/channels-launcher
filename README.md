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

Choose how **Play** works in the **Play in** menu. Each browser remembers its own choice.

| Play in | What happens | Set up once |
|---|---|---|
| VLC, mpv or other (playlist file) | The browser saves a small `.m3u` file and your player opens it | Make your player the app for `.m3u` files, and tell the browser to open them (Chrome: *Always open files of this type* on the first download; Firefox: *Do this automatically for files like this*). Safari always leaves them in Downloads |
| IINA (Mac) | Opens the stream straight in IINA | The browser asks once whether to open IINA |
| VLC link (vlc://) | Opens a `vlc://` link | Works only where VLC is set up to open those links |
| Copy the stream address | Shows the address to paste into any player | None |

The page shows the setup steps for your computer the first time you choose each one.

Live channels use the stream addresses from the DVR's own channel playlist (`/devices/ANY/channels.m3u`), which
include a sign-in token when your DVR uses one. Recordings play from `/dvr/files/<id>/stream.mpg`. **Resume** starts
where you left off in VLC when it opens the playlist file; other players start at the beginning.

Virtual channels are listed but can't be played: the DVR streams them only to the Channels apps.

## How it works

- `server.js` serves the page, reads the lineup, guide and recordings from the DVR, writes the playlist files and
  links, and passes on DVR images (only image paths, only replies that are images).
- Logos and show artwork come from the DVR too. The guide links them at Gracenote's image server
  (`tmsimg.fancybits.co`); the DVR keeps a copy of the same files at `/tmsimg/...`, which the page uses, falling back
  to Gracenote only for an image the DVR doesn't have. So the page needs nothing from the internet.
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
