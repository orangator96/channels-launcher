#!/usr/bin/env node
// Channels Launcher: a small web page listing live TV and recordings from a Channels DVR, whose Play buttons hand the
// DVR's original stream to a player on your computer (IINA, VLC, mpv) instead of a browser player, so the DVR
// doesn't have to transcode. Video never passes through this server: it only serves the page, reads the guide and
// recordings from the DVR, and writes the links.
//   node server.js [DVR_ADDRESS] [--port 8190] [--host 127.0.0.1]
// Node 20+, no packages.
"use strict";
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), dgram = require("node:dgram");
const { normaliseDvr, why, request, parseDns, DvrNotSetUp } = require("./src/dvr_io.js");

const env = k => (process.env[k] || "").trim();
const args = process.argv.slice(2);
const opt = { port: Number(env("PORT") || 8190), host: env("HOST") || "127.0.0.1", dvr: env("DVR_ADDRESS") || env("CHANNELS_DVR") || null };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") opt.port = Number(args[++i]);
  else if (args[i] === "--host") opt.host = args[++i];
  else if (args[i] === "-h" || args[i] === "--help") {
    console.log("Usage: node server.js [DVR_ADDRESS] [--port 8190] [--host 127.0.0.1]\n" +
      "  DVR_ADDRESS  e.g. 192.168.1.50:8089 (default: $DVR_ADDRESS; if none, the page finds or asks for it)\n" +
      "  DATA_DIR     where the chosen DVR address is saved (default: next to server.js)");
    process.exit(0);
  } else if (!args[i].startsWith("-")) opt.dvr = args[i];
}
const DATA_DIR = env("DATA_DIR") || __dirname;
const CONFIG = path.join(DATA_DIR, "launcher_config.json");
const PAGE = fs.readFileSync(path.join(__dirname, "src", "index.html"));

// ---------------------------------------------------------------- the DVR's address
function savedDvr() { try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")).dvr || null; } catch { return null; } }
let dvr = opt.dvr ? normaliseDvr(opt.dvr) : (savedDvr() ? normaliseDvr(savedDvr()) : null);
function saveDvr(base) {
  dvr = base; exportCache = null;
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify({ dvr: base }, null, 2)); } catch (e) { console.warn("Couldn't save the DVR address:", e.message); }
}
// Links go to the player on the viewer's computer, which reaches the DVR itself. A DVR known here as localhost (this
// server runs on the DVR's machine) is, for that computer, the host it opened this page on.
function dvrForViewer(req) {
  const u = new URL(dvr);
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal)$/i.test(u.hostname)) {
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    if (host) u.hostname = host.replace(/^\[|\]$/g, "").includes(":") ? `[${host.replace(/^\[|\]$/g, "")}]` : host;
  }
  return u.origin;
}

// mDNS (Bonjour): Channels DVR advertises _channels_dvr._tcp.local (as in Channels Lineup). Each answer, and
// localhost, is checked by asking it for /devices.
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
  for (const f of await mdnsQuery()) cands.set(f.address, f);
  if (!cands.has("localhost:8089")) cands.set("localhost:8089", { address: "localhost:8089", name: "this machine" });
  const ok = await Promise.all([...cands.values()].map(async c => {
    try { const d = await (await request(normaliseDvr(c.address) + "/devices", { timeout: 2.5, accept: "application/json" })).json(); return Array.isArray(d) ? c : null; }
    catch { return null; }
  }));
  return ok.filter(Boolean);
}

// ---------------------------------------------------------------- stream addresses
// The DVR's own playlist export lists each channel's exact stream.mpg address (with a session token where the DVR
// uses one), so live addresses come from it, read again every few minutes. A channel missing from it gets the
// usual address. Recordings play from /dvr/files/<id>/stream.mpg.
let exportCache = null; // { at, byNumber: Map(number -> url) }
const EXPORT_TTL = 5 * 60 * 1000;
function parseExport(text) {
  const byNumber = new Map(); let num = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#EXTINF/i.test(line)) { const m = /(?:channel-number|tvg-chno)="([^"]+)"/.exec(line); num = m ? m[1] : null; continue; }
    if (!line || line.startsWith("#")) continue;
    if (num && /\/stream\.mpg(\?|$)/.test(line) && !byNumber.has(num)) byNumber.set(num, line);
    num = null;
  }
  return byNumber;
}
async function liveUrl(number) {
  if (!exportCache || Date.now() - exportCache.at > EXPORT_TTL) {
    try { exportCache = { at: Date.now(), byNumber: parseExport(await (await request(dvr + "/devices/ANY/channels.m3u?format=ts", { timeout: 15 })).text()) }; }
    catch (e) { console.warn("Couldn't read the DVR's channel export:", why(e)); exportCache = { at: Date.now(), byNumber: new Map() }; }
  }
  const found = exportCache.byNumber.get(number);
  if (found) { const u = new URL(found), base = new URL(dvr); u.protocol = base.protocol; u.host = base.host; return u.href; }
  return `${dvr}/devices/ANY/channels/${encodeURIComponent(number)}/stream.mpg?format=ts`;
}
const recUrl = id => `${dvr}/dvr/files/${encodeURIComponent(id)}/stream.mpg?format=ts`;
// ...then pointed at the DVR as the viewer's computer reaches it
function forViewer(url, req) { const u = new URL(url), v = new URL(dvrForViewer(req)); u.protocol = v.protocol; u.host = v.host; return u.href; }

// A playlist the browser saves rather than plays (Chrome plays an .m3u it is shown inline), named after the title.
// start (seconds) resumes a recording in VLC; other players start at the beginning.
function playlist(title, url, start) {
  const t = String(title || "Channels").replace(/[\r\n,]+/g, " ").replace(/\s+/g, " ").trim();
  return "#EXTM3U\n" + `#EXTINF:-1,${t}\n` + (start > 0 ? `#EXTVLCOPT:start-time=${Math.floor(start)}\n` : "") + url + "\n";
}
const fileName = title => (String(title || "Channels").replace(/[^\w .()&'-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Channels") + ".m3u";

// ---------------------------------------------------------------- images
// Channel logos and recording thumbnails on the DVR, for the page (which can't read the DVR itself). Only image
// paths the DVR serves, and only replies that are images.
const IMAGE_PATH = /^\/(?:dvr\/files\/\d+\/[\w.%-]+|tmsimg\/[\w./%-]+|tmc\/[\w./%-]+|images?\/[\w./%-]+|dvr\/uploads\/[\w./%-]+)$/i;
// Size settings the DVR's copy of Gracenote's images takes (/tmsimg/...?w=360&h=270)
const IMAGE_QUERY = /^(?:[a-z]{1,8}=\w{1,8})(?:&[a-z]{1,8}=\w{1,8}){0,5}$/i;
async function proxyImage(res, full) {
  const [p, q = ""] = String(full).split(/\?(.*)/s);
  if (!IMAGE_PATH.test(p) || p.includes("..") || (q && !IMAGE_QUERY.test(q))) return send(res, 404, { error: "not an image path" });
  try {
    const r = await request(dvr + p + (q ? "?" + q : ""), { timeout: 15, accept: "image/*" });
    const type = r.headers.get("content-type") || "";
    if (!/^image\//i.test(type)) return send(res, 404, { error: "not an image" });
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=86400" });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { send(res, e.status === 404 ? 404 : 502, { error: why(e) }); }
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
    if (p === "/api/status" && m === "GET") return send(res, 200, { dvr: dvr ? dvr.replace(/^https?:\/\//, "") : null });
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
    if (p === "/api/lineup" && m === "GET") return passJson(res, "/devices/ANY/channels");
    if (p === "/api/guide" && m === "GET") return passJson(res, "/devices/ANY/guide?duration=" + Math.min(86400, Math.max(3600, Number(url.searchParams.get("duration")) || 14400)));
    if (p === "/api/recordings" && m === "GET") { // the DVR's newer list first, then the older one
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      let last;
      for (const q of ["/api/v1/all", "/dvr/files"]) {
        try { const d = await dvrJson(q, 60); if (Array.isArray(d)) return send(res, 200, d); }
        catch (e) { last = e; }
      }
      return send(res, 502, { error: `The DVR at ${dvr} didn't list its recordings: ${last ? why(last) : "unexpected reply"}` });
    }
    if (p === "/img" && m === "GET") { if (!dvr) return send(res, 404, {}); return proxyImage(res, url.searchParams.get("path") || ""); }

    // /play/live/<number>?title=..&as=m3u|url    /play/rec/<id>?title=..&start=..&as=m3u|url
    const pm = /^\/play\/(live|rec)\/([^/]+?)(?:\.m3u)?$/.exec(p);
    if (pm && m === "GET") {
      if (!dvr) return send(res, 409, { error: "No Channels DVR is set up yet." });
      const key = decodeURIComponent(pm[2]);
      if (pm[1] === "live" && !/^[\w.-]{1,20}$/.test(key)) return send(res, 400, { error: "bad channel number" });
      if (pm[1] === "rec" && !/^\d{1,20}$/.test(key)) return send(res, 400, { error: "bad recording id" });
      const stream = forViewer(pm[1] === "live" ? await liveUrl(key) : recUrl(key), req);
      const title = (url.searchParams.get("title") || "").slice(0, 200);
      if (url.searchParams.get("as") === "url") return send(res, 200, { url: stream });
      const start = pm[1] === "rec" ? Math.max(0, Number(url.searchParams.get("start")) || 0) : 0;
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

if (require.main === module) {
  server.listen(opt.port, opt.host, () => {
    console.log(`Channels Launcher: http://${opt.host === "0.0.0.0" ? "localhost" : opt.host}:${opt.port}/` + (dvr ? `  (DVR ${dvr})` : "  (no DVR yet: the page will find or ask for it)"));
  });
}
module.exports = { parseExport, playlist, fileName, IMAGE_PATH, IMAGE_QUERY, server };
