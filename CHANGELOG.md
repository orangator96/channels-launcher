# Changelog

## Unreleased

- **Standalone app** for Windows, Mac (Apple silicon and Intel) and Linux: one download with Node, the server and
  the page inside it, attached to each release. It opens the page in the browser, keeps its settings in your user
  settings folder, and says so if Launcher is already running. Not yet tried on real Windows or Mac machines.

## 0.1.0

First release.

- **On Now**: what each channel is airing, as tiles with artwork, how long is left, and Play.
- **Guide**: the live guide from the DVR's channel playlist and guide data, including virtual channels. Quick with
  a big lineup: it builds only the rows on screen.
- **Filters**: On Now and the guide share a strip of the DVR's own filters: Favorites, All Channels and HD
  Channels as its Live TV client settings turn them on, and the channel collections it lists for its apps, in
  order, matched the way the DVR's own collection preview matches them.
- **Recordings** by show, with each episode's own picture; a series in season and episode order. Stream links are
  marked with their service, and Play opens the service's page.
- **Play** hands the DVR's original stream to a player: a .m3u or VLC (.xspf) playlist on a computer, IINA on a
  Mac (in a window or full screen), or the stream address copied. Resume and virtual channels start at the right
  point (in VLC, with one setting Help explains). Phones and tablets are pointed to the Channels app.
- **Live updates**: the server listens to the DVR's events, so channels, collections, the guide and recordings
  change in an open page as they change on the DVR, without a reload.
- **Settings**, and **Help** that sets up the device you're on: steps for each player, commands to paste where a
  setting can be scripted, what to do on a plain http address in Chrome, and a Folder Action that opens
  playlists in Safari.
- Finds the DVR on the network, or on the machine its container runs on (no host networking), or takes its address.

Not yet tested on real machines: the Mac command that makes VLC or IINA the app for .m3u files, the Windows
PowerShell command for VLC's demuxer setting, and the Safari Folder Action steps.
