#!/usr/bin/env node
// Channels Launcher: a small web page listing live TV and recordings from a Channels DVR, whose Play buttons hand the
// DVR's original stream to a player on your computer (IINA, VLC, mpv) instead of a browser player, so the DVR
// doesn't have to transcode. Video never passes through this server: it only serves the page, reads the guide and
// recordings from the DVR, and writes the links. Images load straight from wherever the DVR's listings point.
//   node server.js [DVR_ADDRESS] [--port 8190] [--host 127.0.0.1]
// Node 20+, no packages.
"use strict";
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), os = require("node:os"), dgram = require("node:dgram"), dns = require("node:dns").promises;
const { normaliseDvr, why, request, parseDns, DvrNotSetUp, sseParser } = require("./src/dvr_io.js");

const env = k => (process.env[k] || "").trim();
const args = process.argv.slice(2);
const opt = { port: Number(env("PORT") || 8190), host: env("HOST") || "127.0.0.1", dvr: env("DVR_ADDRESS") || env("CHANNELS_DVR") || null };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") opt.port = Number(args[++i]);
  else if (args[i] === "--host") opt.host = args[++i];
  else if (args[i] === "-h" || args[i] === "--help") {
    console.log("Usage: node server.js [DVR_ADDRESS] [--port 8190] [--host 127.0.0.1]\n" +
      "  DVR_ADDRESS  e.g. 192.168.1.50:8089 (default: $DVR_ADDRESS; if none, the page finds or asks for it)\n" +
      "  DATA_DIR     where the chosen DVR address is saved (default: next to server.js; for the standalone app,\n" +
      "               your user settings folder)\n" +
      "  --no-open    the standalone app: don't open the page in the browser on start");
    process.exit(0);
  } else if (args[i] === "--no-open") opt.noOpen = true;
  else if (!args[i].startsWith("-")) opt.dvr = args[i];
}
// The standalone app (a Node single executable, built by scripts/build-app.js) carries the page inside itself and
// keeps its settings in the user's settings folder, as desktop apps do.
const sea = (() => { try { const s = require("node:sea"); return s.isSea() ? s : null; } catch { return null; } })();
function userDataDir() {
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Channels Launcher");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Channels Launcher");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "channels-launcher");
}
const DATA_DIR = env("DATA_DIR") || (sea ? userDataDir() : __dirname);
const CONFIG = path.join(DATA_DIR, "launcher_config.json");
const PAGE = sea ? Buffer.from(sea.getAsset("index.html")) : fs.readFileSync(path.join(__dirname, "src", "index.html"));

// ---------------------------------------------------------------- the DVR's address
function savedDvr() { try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")).dvr || null; } catch { return null; } }
let dvr = opt.dvr ? normaliseDvr(opt.dvr) : (savedDvr() ? normaliseDvr(savedDvr()) : null);
function saveDvr(base) {
  dvr = base; exportCache = null; listen();
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify({ dvr: base }, null, 2)); } catch (e) { console.warn("Couldn't save the DVR address:", e.message); }
}
// The container this runs in, if any, and the name it gives the machine it runs on (only if that name works here).
// As in Channels Lineup: with these, a container on a bridge network finds a DVR on its own machine, no host network.
const container = fs.existsSync("/run/.containerenv") ? "podman" : fs.existsSync("/.dockerenv") ? "docker" : "";
let hostAlias = "";
(async () => {
  for (const name of container ? ["host.containers.internal", "host.docker.internal"] : []) {
    try { await dns.lookup(name); hostAlias = name; break; } catch { /* not here */ }
  }
})();
function gateway() { // the default route's gateway: on a bridge network, the machine the container runs on
  try {
    for (const line of fs.readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2] && f[2] !== "00000000") { const h = f[2]; return [6, 4, 2, 0].map(i => parseInt(h.slice(i, i + 2), 16)).join("."); }
    }
  } catch { /* not Linux */ }
  return null;
}

// Links go to the player on the viewer's computer, which reaches the DVR itself. A DVR known here only as this
// machine (localhost, or from a container: the host's alias or the bridge network's gateway) is, for that computer,
// the host it opened this page on.
function dvrForViewer(req) {
  const u = new URL(dvr), gw = container ? gateway() : null;
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal|host\.containers\.internal)$/i.test(u.hostname) || (gw && u.hostname === gw)) {
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    if (host) u.hostname = host.replace(/^\[|\]$/g, "").includes(":") ? `[${host.replace(/^\[|\]$/g, "")}]` : host;
  }
  return u.origin;
}

// mDNS (Bonjour): Channels DVR advertises _channels_dvr._tcp.local (as in Channels Lineup). Multicast doesn't leave
// a container's bridge network, so the machine it runs on is tried too, and localhost. Each is checked by asking it
// for /devices.
function mdnsQuery(timeout = 1500) {
  return new Promise(resolve => {
    const found = new Map(); let sock;
    const done = () => { try { sock.close(); } catch { } resolve([...found.values()]); };
    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      const nm = "_channels_dvr._tcp.local".split(".");
      const q = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
        ...nm.map(p => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0, 0, 12, 0x80, 1])]);
      sock.on("message", (msg, rinfo) => {
        try {
          const recs = parseDns(msg), srv = recs.find(r => r.type === 33), a = recs.find(r => r.type === 1), ptr = recs.find(r => r.type === 12);
          if (!ptr && !srv) return;
          const ip = a ? a.data : rinfo.address, port = srv ? srv.port : 8089;
          found.set(`${ip}:${port}`, { address: `${ip}:${port}`, name: ptr ? ptr.data.split("._channels_dvr")[0] : (srv ? srv.target : "") });
        } catch { /* not ours */ }
      });
      sock.on("error", done);
      sock.bind(0, () => { sock.send(q, 5353, "224.0.0.251"); setTimeout(done, timeout); });
    } catch { resolve([]); }
  });
}
async function discover() {
  const cands = new Map();
  const add = (address, name) => { if (!cands.has(address)) cands.set(address, { address, name }); };
  for (const f of await mdnsQuery()) add(f.address, f.name);
  if (hostAlias) add(`${hostAlias}:8089`, "this server");
  const gw = gateway(); if (gw && container) add(`${gw}:8089`, "this server");
  add("localhost:8089", "this machine");
  const ok = await Promise.all([...cands.values()].map(async c => {
    try { const d = await (await request(normaliseDvr(c.address) + "/devices", { timeout: 2.5, accept: "application/json" })).json(); return Array.isArray(d) ? c : null; }
    catch { return null; }
  }));
  return ok.filter(Boolean);
}

// ---------------------------------------------------------------- channels and stream addresses
// The DVR's own playlist export is the channel list: what it offers for playback, each with its name, logo, group
// and exact stream.mpg address (with a sign-in token where the DVR uses one). Read again every few minutes.
// The guide's filters, as the DVR's Live TV settings for its apps have them (Settings → Client Settings, and
// Channel Collections): which built-in filters show (Favorites, All Channels, HD Channels; Recent isn't offered
// here), and which collections, in order. A collection's channels are named by their ID, or their number when
// they have none; each also lists the favorite and HD channels by that name.
async function guideFilters() {
  const [global, collections, channels] = await Promise.all([
    dvrJson("/dvr/clients/settings/global", 15).catch(() => ({})),   // older DVRs: the apps' defaults
    dvrJson("/dvr/collections/channels", 15).catch(() => []),
    dvrJson("/devices/ANY/channels", 30).catch(() => []),
  ]);
  const g = global && typeof global === "object" && !Array.isArray(global) ? global : {};
  const on = k => String(g[k] ?? "true") !== "false";
  const bySlug = new Map((Array.isArray(collections) ? collections : []).filter(c => c && c.slug != null).map(c => [String(c.slug), c]));
  const shown = String(g["serverside.channelcollections"] || "").split(",").map(x => x.trim()).filter(x => bySlug.has(x));
  const list = (v) => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  const key = c => String(c.ID || c.GuideNumber || "");
  const chans = Array.isArray(channels) ? channels.filter(c => c && !(c.Hidden === 1 || c.Hidden === true)) : [];
  return {
    guideBar: on("general.showguidefilters"),
    builtins: { favorites: on("general.showfavoritesfilter"), all: on("general.showallchannelsfilter"), hd: on("general.showhdchannelsfilter") },
    favorites: chans.filter(c => c.Favorite).map(key).filter(Boolean),
    hd: chans.filter(c => c.HD).map(key).filter(Boolean),
    collections: shown.map(slug => { const c = bySlug.get(slug);
      return { slug, name: String(c.name || "").trim() || "Collection", items: list(c.items), genres: list(c.genres), categories: list(c.categories),
        tags: list(c.tags), keywords: list(c.keywords), excluded_sources: list(c.excluded_sources) }; }),
  };
}

// Recordings play from /dvr/files/<id>/stream.mpg.

// The newer list doesn't say where a stream link (.strmlnk) goes; the older one carries each file's StreamLinks.
// Add link_host to those recordings so the page can name the service when no tag does.
async function withLinkHosts(list) {
  if (!list.some(r => r && /\.strmlnk$/i.test(r.path || ""))) return list;
  let files;
  try { files = await dvrJson("/dvr/files", 60); } catch { return list; }
  const hosts = new Map();
  for (const f of Array.isArray(files) ? files : []) {
    const u = f && Array.isArray(f.StreamLinks) && f.StreamLinks.find(x => typeof x === "string");
    if (u) try { hosts.set(String(f.ID), new URL(u).hostname.toLowerCase()); } catch { /* not a web address */ }
  }
  return list.map(r => r && hosts.has(String(r.id)) ? { ...r, link_host: hosts.get(String(r.id)) } : r);
}
let exportCache = null; // { at, channels: [{ number, name, logo, group, url }] }
// While the DVR's event stream is connected, a change on the DVR clears this, so it's kept for hours; without it
// (an older DVR, or the stream down), a minute
const exportTtl = () => live.connected ? 6 * 3600 * 1000 : 60 * 1000;
const attr = (line, name) => { const m = new RegExp(`${name}="([^"]*)"`).exec(line); return m ? m[1] : ""; };
function parseExport(text) {
  const channels = [], seen = new Set(); let info = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#EXTINF/i.test(line)) {
      const number = attr(line, "tvg-chno") || attr(line, "channel-number");
      const comma = line.indexOf(",", line.lastIndexOf('"') + 1);
      info = number ? { number, name: (comma >= 0 ? line.slice(comma + 1) : "").trim() || attr(line, "tvg-name"),
        logo: attr(line, "tvg-logo"), group: attr(line, "group-title") } : null;
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    if (info && /\/stream\.mpg(\?|$)/.test(line) && !seen.has(info.number)) { seen.add(info.number); channels.push({ ...info, url: line }); }
    info = null;
  }
  return channels;
}
async function exportChannels() {
  if (!exportCache || Date.now() - exportCache.at > exportTtl()) {
    const channels = parseExport(await (await request(dvr + "/devices/ANY/channels.m3u?format=ts", { timeout: 20 })).text());
    exportCache = { at: Date.now(), channels };
  }
  return exportCache.channels;
}
// The export's addresses use the DVR's own address for itself; links use the DVR as this setup reaches it.
// ---------------------------------------------------------------- the DVR's events, passed on to open pages
// Channels DVR sends events on /dvr/events/subscribe as things happen (as Channels Lineup listens to them). Each is
// sorted by what it changes, and open pages hear about it on /api/events, a burst at a time, and read again only what
// changed: no polling. Activity and job events (watching, recording: dozens a minute while busy) change nothing here.
// Each kind is logged the first time it arrives, so the log shows what this DVR sends.
const live = { connected: false, abort: null, timer: null, pending: new Set(), seen: new Set(), counts: {}, sent: [], since: null, bytes: 0, sample: "" };
const pages = new Set();
function eventKind(type) {
  if (/^(activities|jobs)\./.test(type)) return null;
  if (/^(guide|programs)\./.test(type)) return "guide";                 // listings refreshed
  if (/^(files|groups|recordings)\./.test(type)) return "recordings";   // a recording added, changed or deleted
  return "lineup";   // sources, channels, collections, client settings: anything else could change the channels
}
function onDvrEvent(ev) {
  const type = String(ev.Type || "").replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 80);
  if (!type || type === "hello") return;
  if (!live.seen.has(type) && live.seen.size < 200) { live.seen.add(type); console.log(`DVR event (first of its kind): ${type}`); }
  if (live.seen.has(type)) live.counts[type] = (live.counts[type] || 0) + 1;   // for /api/status
  const kind = eventKind(type);
  if (!kind) return;
  if (kind === "lineup") exportCache = null;
  live.pending.add(kind);
  if (live.timer) return;
  // one message per burst: a source rescan sends many
  live.timer = setTimeout(() => {
    live.timer = null;
    const what = [...live.pending]; live.pending.clear();
    toPages({ type: "changed", what });
    live.sent.push({ at: new Date().toISOString(), what, pages: pages.size }); if (live.sent.length > 20) live.sent.shift();
  }, 2000);
}
function toPages(obj) {
  const text = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of pages) {
    if (res.destroyed || res.writableEnded) { pages.delete(res); continue; }
    try { res.write(text); } catch { pages.delete(res); }
  }
}
setInterval(() => { for (const res of pages) { try { res.write(": keep-alive\n\n"); } catch { pages.delete(res); } } }, 25000).unref();
async function listen() {
  if (live.abort) live.abort.abort();
  live.connected = false;
  if (!dvr) return;
  const ctl = new AbortController(), from = dvr; live.abort = ctl;
  for (let wait = 5; !ctl.signal.aborted; wait = Math.min(wait * 2, 300)) {
    try {
      const r = await fetch(from + "/dvr/events/subscribe", { headers: { Accept: "text/event-stream", "User-Agent": "ChannelsLauncher/1" }, signal: ctl.signal });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      wait = 5;
      if (!live.connected) { live.connected = true; live.since = new Date().toISOString(); exportCache = null; toPages({ type: "changed", what: ["lineup", "guide", "recordings"] }); }
      const dec = new TextDecoder(), parse = sseParser();
      for await (const chunk of r.body) {
        const text = dec.decode(chunk, { stream: true });
        live.bytes += chunk.length; if (live.sample.length < 600) live.sample += text.slice(0, 600 - live.sample.length);   // for /api/status
        for (const ev of parse(text)) {
          try { onDvrEvent(ev); } catch (e) { console.warn("DVR event not handled:", why(e)); }
        }
      }
    } catch { if (ctl.signal.aborted) return; }
    live.connected = false;   // until it's back, channels are read again after a minute
    await new Promise(res => setTimeout(res, wait * 1000).unref());
  }
}

function onDvr(url) { const u = new URL(url), base = new URL(dvr); u.protocol = base.protocol; u.host = base.host; return u.href; }
const recUrl = id => `${dvr}/dvr/files/${encodeURIComponent(id)}/stream.mpg?format=ts`;
// ...and then as the viewer's computer reaches it
// A recording's own pictures (its preview frame) are on the DVR, at the address this server reached it by. From a
// container that's a name only the container knows (host.containers.internal): give them the viewer's address for it.
function onViewer(list, req) {
  const origin = new URL(dvr).origin;
  const fix = o => { if (!o || typeof o !== "object") return o; const out = { ...o };
    for (const [k, v] of Object.entries(out)) if (typeof v === "string" && v.startsWith(origin + "/")) out[k] = forViewer(v, req);
    if (out.Airing && typeof out.Airing === "object") out.Airing = fix(out.Airing);
    return out; };
  return list.map(fix);
}
function forViewer(url, req) { const u = new URL(url), v = new URL(dvrForViewer(req)); u.protocol = v.protocol; u.host = v.host; return u.href; }

// A virtual channel airs a recording with its commercials cut out, so a point in the airing is later in the file:
// past every commercial break already skipped. commercials is the file's flat list [start, end, start, end, ...].
function virtualOffset(elapsed, commercials) {
  let p = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
  if (!Array.isArray(commercials)) return p;
  for (let i = 0; i + 1 < commercials.length; i += 2) {
    const a = commercials[i], b = commercials[i + 1];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    if (p >= a) p += b - a; else break;
  }
  return p;
}

// A playlist the browser saves rather than plays (Chrome plays an .m3u it is shown inline), named after the title.
// start (seconds) is where VLC starts playing.
function playlist(title, url, start) {
  const t = String(title || "Channels").replace(/[\r\n,]+/g, " ").replace(/\s+/g, " ").trim();
  return "#EXTM3U\n" + `#EXTINF:-1,${t}\n` + (start > 0 ? `#EXTVLCOPT:start-time=${Math.floor(start)}\n` : "") + url + "\n";
}
// VLC's own playlist format, which VLC claims when installed (so it opens in VLC with no setup, where .m3u may go to
// the Music app on a Mac). Its VLC extension carries the start point.
const xml = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
function xspf(title, url, start) {
  const t = xml(String(title || "Channels").replace(/\s+/g, " ").trim());
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<playlist xmlns="http://xspf.org/ns/0/" xmlns:vlc="http://www.videolan.org/vlc/playlist/ns/0/" version="1">\n' +
    `  <title>${t}</title>\n  <trackList>\n    <track>\n      <location>${xml(url)}</location>\n      <title>${t}</title>\n` +
    (start > 0 ? `      <extension application="http://www.videolan.org/vlc/playlist/0">\n        <vlc:id>0</vlc:id>\n        <vlc:option>start-time=${Math.floor(start)}</vlc:option>\n      </extension>\n` : "") +
    "    </track>\n  </trackList>\n</playlist>\n";
}
const fileName = (title, ext = "m3u") => (String(title || "Channels").replace(/[^\w .()&'-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Channels") + "." + ext;

// ---------------------------------------------------------------- logos
// A copy of a channel logo on this app's own address, so the page can measure it and show dark logos on a light
// background (as Channels Lineup does: a page may read the pixels only of images from its own address). Only logos
// the DVR's listings name, so this isn't a way to fetch anything else. Kept in memory for a day.
const logoCache = new Map(); // url -> { at, type, body } | { at, failed: true }
const LOGO_TTL = 24 * 3600 * 1000, LOGO_FAILED_TTL = 10 * 60 * 1000, LOGO_MAX = 2 * 1024 * 1024, LOGO_CACHE_MAX = 2000;
let guideLogos = new Set();   // logos of channels only the guide lists (virtual channels), from the last guide read
async function knownLogo(u) {
  if (guideLogos.has(u)) return true;
  try { return (await exportChannels()).some(c => c.logo === u); } catch { return false; }
}
async function sendLogo(res, u) {
  if (!/^https?:\/\//i.test(u) || !(await knownLogo(u))) return send(res, 404, { error: "not a logo the DVR lists" });
  let hit = logoCache.get(u);
  if (!hit || Date.now() - hit.at > (hit.failed ? LOGO_FAILED_TTL : LOGO_TTL)) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0 (ChannelsLauncher)" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!/^image\//.test(type)) throw new Error("not an image");
      const body = Buffer.from(await r.arrayBuffer());
      if (body.length > LOGO_MAX) throw new Error("too large");
      hit = { at: Date.now(), type, body };
    } catch { hit = { at: Date.now(), failed: true }; }
    if (logoCache.size >= LOGO_CACHE_MAX) logoCache.delete(logoCache.keys().next().value);
    logoCache.set(u, hit);
  }
  // the page then loads it from its own address instead, without the dark-logo fix
  if (hit.failed) return send(res, 502, { error: "the logo couldn't be fetched" });
  res.writeHead(200, { "Content-Type": hit.type, "Cache-Control": "public, max-age=86400" });
  res.end(hit.body);
}

// ---------------------------------------------------------------- HTTP
function send(res, status, body, headers = {}) {
  const json = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, { "Content-Type": json ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(json ? JSON.stringify(body) : body);
}
async function readJson(req) {
  let s = ""; for await (const c of req) { s += c; if (s.length > 10000) throw new Error("too large"); }
  return s ? JSON.parse(s) : {};
}
async function dvrJson(p, timeout = 30) {
  const t = await (await request(dvr + p, { timeout, accept: "application/json" })).text();
  return t ? JSON.parse(t) : null;
}
async function passJson(res, p) {
  if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
  try { send(res, 200, await dvrJson(p)); }
  catch (e) { send(res, 502, { error: e instanceof DvrNotSetUp ? e.message : `The DVR at ${dvr} didn't answer: ${why(e)}` }); }
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, "http://x"); } catch { return send(res, 400, "bad request"); }
  const p = url.pathname, m = req.method;
  try {
    if (p === "/" && m === "GET") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); return res.end(PAGE); }
    if (p === "/favicon.ico" && m === "GET") { res.writeHead(204); return res.end(); }   // the page names its own (an SVG)
    if (p === "/api/events" && m === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ type: "hello", live: live.connected })}\n\n`);
      pages.add(res); req.on("close", () => pages.delete(res));
      return;
    }
    if (p === "/api/status" && m === "GET") return send(res, 200, { dvr: dvr ? dvr.replace(/^https?:\/\//, "") : null, origin: dvr ? dvrForViewer(req) : null,
      // what the DVR's event stream brought, and what was passed on to open pages: for checking it works
      events: { connected: live.connected, since: live.since, bytes: live.bytes, sample: live.sample, received: live.counts, sentToPages: live.sent, pagesListening: pages.size } });
    if (p === "/api/discover" && m === "GET") return send(res, 200, { found: await discover() });
    if (p === "/api/dvr" && m === "POST") {
      const body = await readJson(req), want = String(body.address || "").trim();
      if (!want) return send(res, 400, { error: "Enter your Channels DVR's address, e.g. 192.168.1.50:8089." });
      const base = normaliseDvr(want);
      try { const d = await (await request(base + "/devices", { timeout: 5, accept: "application/json" })).json(); if (!Array.isArray(d)) throw new Error("not a Channels DVR"); }
      catch (e) { return send(res, 400, { error: `No Channels DVR answered at ${want}: ${e instanceof DvrNotSetUp ? e.message : why(e)}` }); }
      saveDvr(base);
      return send(res, 200, { dvr: base.replace(/^https?:\/\//, "") });
    }
    if (p === "/api/channels" && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      // each with its stream address as the viewer reaches it, so the page can copy it in the click itself
      try { return send(res, 200, (await exportChannels()).map(c => ({ ...c, url: forViewer(onDvr(c.url), req) }))); }
      catch (e) { return send(res, 502, { error: e instanceof DvrNotSetUp ? e.message : `The DVR at ${dvr} didn't list its channels: ${why(e)}` }); }
    }
    if (p === "/api/guide" && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      try {
        const g = await dvrJson("/devices/ANY/guide?duration=" + Math.min(86400, Math.max(3600, Number(url.searchParams.get("duration")) || 14400)), 60);
        guideLogos = new Set((Array.isArray(g) ? g : []).map(i => i && i.Channel && i.Channel.Image).filter(Boolean));
        return send(res, 200, g);
      } catch (e) { return send(res, 502, { error: e instanceof DvrNotSetUp ? e.message : `The DVR at ${dvr} didn't answer: ${why(e)}` }); }
    }
    if (p === "/api/filters" && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      try { return send(res, 200, await guideFilters()); }
      catch (e) { return send(res, 502, { error: e instanceof DvrNotSetUp ? e.message : `The DVR at ${dvr} didn't answer: ${why(e)}` }); }
    }
    if (p === "/logo" && m === "GET") return sendLogo(res, url.searchParams.get("u") || "");
    if (p === "/api/recordings" && m === "GET") { // the DVR's newer list first, then the older one
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      let last;
      for (const q of ["/api/v1/all", "/dvr/files"]) {
        try { const d = await dvrJson(q, 60); if (Array.isArray(d)) return send(res, 200, onViewer(q === "/api/v1/all" ? await withLinkHosts(d) : d, req)); }
        catch (e) { last = e; }
      }
      return send(res, 502, { error: `The DVR at ${dvr} didn't list its recordings: ${last ? why(last) : "unexpected reply"}` });
    }

    // /link/<id>: a stream link's web page (an imported .strmlnk that points at a streaming service, not a video)
    const lm = /^\/link\/(\d{1,20})$/.exec(p);
    if (lm && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      let f = null;
      try { f = await dvrJson(`/dvr/files/${lm[1]}`, 15); } catch { /* answered below */ }
      const to = (f && Array.isArray(f.StreamLinks) ? f.StreamLinks : []).find(u => typeof u === "string" && /^https?:\/\//i.test(u));
      if (!to) return send(res, 404, { error: "This recording has no stream link to open." });
      res.writeHead(302, { Location: to, "Cache-Control": "no-store" }); return res.end();
    }

    // /play/live/<number>   /play/rec/<id>?start=<s>   /play/virtual/<id>?aired=<unix s when the airing began>
    // each with &title=..; .m3u or .xspf for a playlist file, or as=url for { url, start }
    const pm = /^\/play\/(live|rec|virtual)\/([^/]+?)(?:\.(m3u|xspf))?$/.exec(p);
    if (pm && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      const kind = pm[1], key = decodeURIComponent(pm[2]);
      if (kind === "live" && !/^[\w.-]{1,20}$/.test(key)) return send(res, 400, { error: "bad channel number" });
      if (kind !== "live" && !/^\d{1,20}$/.test(key)) return send(res, 400, { error: "bad recording id" });
      let stream, start = 0;
      if (kind === "live") {
        const ch = (await exportChannels()).find(c => c.number === key);
        if (!ch) return send(res, 404, { error: `Channel ${key} isn't one the DVR offers for playback.` });
        stream = onDvr(ch.url);
      } else {
        stream = recUrl(key);
        if (kind === "rec") start = Math.max(0, Number(url.searchParams.get("start")) || 0);
        else {
          const aired = Number(url.searchParams.get("aired"));
          let commercials = null;
          try { const f = await dvrJson(`/dvr/files/${key}`, 15); commercials = f && (f.Commercials || f.commercials); } catch { /* start without them */ }
          start = Number.isFinite(aired) && aired > 0 ? virtualOffset(Date.now() / 1000 - aired, commercials) : 0;
        }
      }
      stream = forViewer(stream, req);
      const title = (url.searchParams.get("title") || "").slice(0, 200);
      if (url.searchParams.get("as") === "url") return send(res, 200, { url: stream, start: Math.floor(start) });
      if (pm[3] === "xspf") return send(res, 200, xspf(title, stream, start), {
        "Content-Type": "application/xspf+xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName(title, "xspf")}"`,
      });
      return send(res, 200, playlist(title, stream, start), {
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName(title)}"`,
      });
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(m, p, e);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
});

// The standalone app opens the page in the browser, as double-clicking it should.
function openInBrowser(url) {
  const { spawn } = require("node:child_process");
  const [cmd, argv] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  try { spawn(cmd, argv, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref(); } catch { /* no browser to open */ }
}
// A window that closes the moment the app stops would hide why: let the reader see it first.
function stopAfterReading(code) {
  if (!sea || !process.stdin.isTTY) process.exit(code);
  console.log("\nPress Enter to close.");
  process.stdin.resume(); process.stdin.once("data", () => process.exit(code));
}

if (require.main === module || sea) {
  const url = `http://${["0.0.0.0", "::"].includes(opt.host) ? "localhost" : opt.host.includes(":") ? `[${opt.host}]` : opt.host}:${opt.port}/`;
  server.on("error", e => {
    if (e.code === "EADDRINUSE") {
      console.error(`Port ${opt.port} is already in use: Channels Launcher may already be running. Use --port to pick another.`);
      if (sea && !opt.noOpen) openInBrowser(url);
    } else console.error("Channels Launcher couldn't start:", e.message);
    stopAfterReading(1);
  });
  listen();
  server.listen(opt.port, opt.host, () => {
    console.log(`Channels Launcher: ${url}` + (dvr ? `  (DVR ${dvr})` : "  (no DVR yet: the page will find or ask for it)"));
    if (sea) {
      console.log(`Settings: ${CONFIG}\nLeave this window open while you use Launcher; close it to stop.`);
      if (!opt.noOpen) openInBrowser(url);
    }
  });
}
module.exports = { parseExport, virtualOffset, playlist, xspf, fileName, eventKind, server, listen };
