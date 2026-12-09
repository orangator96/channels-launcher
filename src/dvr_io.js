// Copied from Channels Lineup (src/dvr_io.js); keep the two in step when fixing either.
// Talking to the Channels DVR from Node: the engine's `io` (see src/engine.js), plus the error details the
// app shows when the DVR can't be reached. Node 20+ (global fetch), no packages.
"use strict";
const dns = require("node:dns").promises, net = require("node:net");

class DvrNotSetUp extends Error {}
const bareAddr = u => String(u || "").replace(/^https?:\/\//, "");
// What someone types for their DVR → "http://host:port". Port 8089 unless one is given; a path (the web admin's
// /admin, say) is dropped, as the DVR's API is at the root; a bare IPv6 address gets its brackets.
function normaliseDvr(addr) {
  addr = String(addr).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(addr)) {
    const bare = addr.split("/")[0];
    if (!bare.includes("[") && (bare.match(/:/g) || []).length > 1) addr = `[${bare}]` + addr.slice(bare.length);
    addr = "http://" + addr;
  }
  const hostPart = addr.split("://")[1].split("/")[0];
  const hasPort = /:\d+$/.test(hostPart) && !/^\[[^\]]*\]$/.test(hostPart);
  let u;
  try { u = new URL(addr); } catch { return addr; } // leave it: connecting will say what's wrong
  const host = u.hostname.includes(":") && !u.hostname.startsWith("[") ? `[${u.hostname}]` : u.hostname;
  const port = u.port ? `:${u.port}` : (hasPort || u.protocol === "https:" ? "" : ":8089");
  return `${u.protocol}//${host}${port}`;
}
// An error's cause in plain words ("connection refused", "timed out", ...)
function why(e) {
  const c = (e && e.cause) || e || {};
  if (e && e.name === "TimeoutError" || c.name === "TimeoutError") return "timed out";
  const code = c.code || (c.errors && c.errors[0] && c.errors[0].code);
  return ({ ECONNREFUSED: "connection refused", ENETUNREACH: "network is unreachable", EHOSTUNREACH: "no route to host",
    ENOTFOUND: "name not found", EAI_AGAIN: "name lookup failed", ECONNRESET: "connection reset", ETIMEDOUT: "timed out" })[code]
    || (c.message || (e && e.message) || "error");
}
const errCode = e => { const c = (e && e.cause) || e || {}; return c.code || (c.errors && c.errors[0] && c.errors[0].code) || null; };

async function request(url, { method = "GET", body = null, timeout = 30, accept = "*/*" } = {}) {
  const r = await fetch(url, { method, body, redirect: "follow", signal: AbortSignal.timeout(timeout * 1000),
    headers: { "User-Agent": "ChannelsLauncher/1", Accept: accept, ...(body !== null ? { "Content-Type": "application/json" } : {}) } });
  // a Channels DVR that hasn't been signed in to yet sends every API call to its welcome page
  if (/\/welcome\/?$/.test(new URL(r.url).pathname) && !url.includes("/welcome"))
    throw new DvrNotSetUp(`The Channels DVR at ${new URL(url).origin} isn't set up yet: open it in a browser and sign in to your Channels account first`);
  if (!r.ok) { const e = new Error(`HTTP ${r.status} from ${new URL(url).pathname}`); e.status = r.status; e.body = await r.text().catch(() => ""); throw e; }
  return r;
}

// The engine's io for a DVR. opts.beforePut(slug, newBody): called before a collection is overwritten (backups).
function dvrIo(base, opts = {}) {
  const abs = p => /^https?:\/\//.test(p) ? p : base() + p;
  return {
    get cacheKey() { return base(); },
    async json(path, { timeout = 30 } = {}) { const t = await (await request(abs(path), { timeout, accept: "application/json" })).text(); return t ? JSON.parse(t) : null; },
    async text(path, { timeout = 30 } = {}) { return (await request(abs(path), { timeout })).text(); },
    async send(method, path, body) {
      const m = /^\/dvr\/collections\/channels\/([^/]+)$/.exec(path);
      if (method === "PUT" && m && opts.beforePut) await opts.beforePut(decodeURIComponent(m[1]), body);
      const t = await (await request(abs(path), { method, body: JSON.stringify(body), accept: "application/json" })).text();
      try { return t ? JSON.parse(t) : null; } catch { return null; }
    },
    log: opts.log || (() => {}),
  };
}

// Why the DVR can't be reached, seen from this server: what its name resolves to here (in a container that can
// differ from your computer) and what happened with each address. "" if that can't be worked out.
async function reachDetail(url) {
  try {
    const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, ""), port = +u.port || (u.protocol === "https:" ? 443 : 80);
    let addrs;
    if (net.isIP(host)) addrs = [{ address: host, family: net.isIP(host) }];
    else try { addrs = await dns.lookup(host, { all: true }); }
    catch (e) { return `This server can't look up the name ${host} (${why(e)}). Try the DVR's IP address instead.`; }
    const seen = [], res = [];
    for (const a of addrs) {
      if (seen.includes(a.address)) continue;
      seen.push(a.address);
      res.push(await new Promise(done => {
        const s = net.connect({ host: a.address, port, family: a.family, timeout: 3000 });
        s.on("connect", () => { s.destroy(); done(`${a.address} accepts connections`); });
        s.on("timeout", () => { s.destroy(); done(`${a.address} doesn't answer`); });
        s.on("error", e => done(`${a.address}: ${why(e)}`));
      }));
    }
    let out = seen.includes(host) ? "From this server, " + res.join("; ") : `From this server, ${host} is ` + res.join("; ");
    if (seen.some(a => a.includes(":")) && res.some(r => r.split(": ")[0].includes(":") && /unreachable|not supported/.test(r))) out += ". IPv6 doesn't work here, so use the DVR's IPv4 address";
    return out + ".";
  } catch { return ""; }
}

// A DNS message → its records. Anything on the network can send mDNS packets, so every read is bounds-checked: a
// truncated or malformed packet throws (the caller skips it) instead of looping or reading past the end.
function parseDns(b) {
  const bad = () => { throw new Error("malformed DNS packet"); };
  const need = (off, n) => { if (!Number.isInteger(off) || off < 0 || off + n > b.length) bad(); };
  const name = (off, depth = 0) => {
    if (depth > 10) bad(); // compression pointers pointing round in circles
    const parts = [];
    for (let labels = 0; ; labels++) {
      if (labels > 127) bad();
      need(off, 1);
      const len = b[off];
      if (len === 0) return [parts.join("."), off + 1];
      if ((len & 0xc0) === 0xc0) {
        need(off, 2);
        const [rest] = name(((len & 0x3f) << 8) | b[off + 1], depth + 1);
        parts.push(rest);
        return [parts.join("."), off + 2];
      }
      if (len > 63) bad();
      need(off + 1, len);
      parts.push(b.toString("utf8", off + 1, off + 1 + len));
      off += len + 1;
    }
  };
  need(0, 12);
  const qd = b.readUInt16BE(4), n = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10), out = [];
  let o = 12;
  for (let i = 0; i < qd; i++) o = name(o)[1] + 4;
  for (let i = 0; i < n; i++) {
    const [nm, o2] = name(o);
    need(o2, 10);
    const type = b.readUInt16BE(o2), len = b.readUInt16BE(o2 + 8), d = o2 + 10;
    need(d, len);
    const r = { name: nm, type };
    if (type === 1 && len >= 4) r.data = [...b.subarray(d, d + 4)].join(".");
    else if (type === 12) r.data = name(d)[0];
    else if (type === 33 && len >= 6) { r.port = b.readUInt16BE(d + 4); r.target = name(d + 6)[0]; }
    out.push(r);
    o = d + len;
  }
  return out;
}

// Reads the DVR's event stream (/dvr/events/subscribe): feed it text as it arrives, get back the JSON objects in it.
// Channels DVR sends each event as a bare line of JSON ({"Type":"hello",...}); standard server-sent events are read
// too: lines end with \n, \r\n or \r; a message's data: lines are joined and ends at a blank line;
// comments (": ping") and other fields are skipped. A message that isn't a JSON object is dropped, and so is one
// that grows past maxBytes without ending, so a broken stream can't use up memory.
function sseParser(maxBytes = 1 << 20) {
  let buf = "", data = [], size = 0;
  const flush = out => {
    if (data.length) {
      const text = data.join("\n").trim();
      if (text.startsWith("{")) { try { const v = JSON.parse(text); if (v && typeof v === "object" && !Array.isArray(v)) out.push(v); } catch { /* not JSON */ } }
    }
    data = []; size = 0;
  };
  return chunk => {
    const out = [];
    buf += chunk;
    let m;
    while ((m = /\r\n|\r|\n/.exec(buf))) {
      // a lone \r at the very end may be the first half of \r\n: wait for the next chunk
      if (m[0] === "\r" && m.index === buf.length - 1) break;
      const line = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
      if (line === "") { flush(out); continue; }
      // a bare JSON line, as Channels DVR sends: one event on its own
      if (line.trimStart().startsWith("{")) {
        flush(out);
        if (line.length <= maxBytes) { try { const v = JSON.parse(line); if (v && typeof v === "object" && !Array.isArray(v)) out.push(v); } catch { /* not JSON */ } }
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":"), field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field !== "data") continue;
      // A DVR that sends one JSON object per data: line without blank lines between: take each as it comes
      if (data.length && value.trim().startsWith("{") && data.join("\n").trim().endsWith("}")) flush(out);
      data.push(value); size += value.length;
      if (size > maxBytes) { data = []; size = 0; }
    }
    if (buf.length > maxBytes) buf = "";
    return out;
  };
}

module.exports = { DvrNotSetUp, bareAddr, normaliseDvr, why, errCode, request, dvrIo, reachDetail, parseDns, sseParser };
