// A pretend Channels DVR for tests and screenshots: a lineup, a guide that starts at the current hour, recordings,
// the channel playlist export and a few images. node tests/mock_dvr.js [port]
"use strict";
const http = require("node:http");
const port = Number(process.argv[2] || 18089);
const now = Date.now(), hour = Math.floor(now / 3600000) * 3600;
const zlib = require("node:zlib");
// A small RGBA PNG: rgba(x, y) -> [r, g, b, a]
function pngOf(w, h, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), sum = Buffer.alloc(4);
    len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, sum]); };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(rgba(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// a dark wordmark on transparency with wide padding (vanishes on a dark row), and a white one
const DARK = pngOf(120, 90, (x, y) => x > 40 && x < 80 && y > 38 && y < 52 ? [15, 20, 30, 255] : [0, 0, 0, 0]);
const WHITE = pngOf(120, 90, (x, y) => x > 10 && x < 110 && y > 20 && y < 70 ? [245, 245, 245, 255] : [0, 0, 0, 0]);
const png = pngOf(16, 9, () => [70, 90, 130, 255]);

const channels = [
  ["2.1", "WCBS", "CBS"], ["4.1", "WNBC", "NBC"], ["5.1", "WNYW", "FOX"], ["7.1", "WABC", "ABC"], ["13.1", "WNET", "PBS"],
  ["6002", "CNN", ""], ["6010", "ESPN", ""], ["6011", "ESPN2", ""], ["6020", "HGTV", ""], ["6030", "Food Network", ""],
  ["6040", "History", ""], ["6050", "TNT", ""], ["6060", "Bravo", ""], ["6070", "Nickelodeon", ""], ["9001", "Pluto TV Movies", ""],
];
// LOTS=1: a lineup the size of a big real one (about 500 channels), for timing the page
if (process.env.LOTS === "1") for (let k = 0; k < 485; k++) channels.push([String(10000 + k), `Channel ${k}`, ""]);
const shows = ["Evening News", "Jeopardy!", "The Great British Baking Show", "Monday Night Football", "Antiques Roadshow",
  "Anderson Cooper 360", "SportsCenter", "College Basketball", "House Hunters", "Chopped", "Pawn Stars", "NBA Basketball",
  "Below Deck", "SpongeBob SquarePants", "The Fugitive"];
const lengths = [30, 30, 60, 180, 60, 60, 60, 120, 30, 60, 30, 150, 60, 30, 120];
// what each show is, as the guide says (for the filters and smart collections)
const KIND = { "Evening News": [["Show"], ["News"]], "Anderson Cooper 360": [["Series"], ["News"]], "Monday Night Football": [["Sports event"], ["Football"]],
  "SportsCenter": [["Sports non-event"], ["Sports talk"]], "College Basketball": [["Sports event"], ["Basketball"]], "NBA Basketball": [["Sports event"], ["Basketball"]],
  "The Fugitive": [["Movie"], ["Thriller"]] };
function airings(i) {
  const out = []; let t = hour - 3600 + (i % 3) * 900;
  for (let k = 0; t < hour + 8 * 3600; k++) {
    const d = lengths[(i + k) % lengths.length] * 60;
    const title = shows[(i + k) % shows.length], [Categories, Genres] = KIND[title] || [["Episode", "Series"], ["Reality"]];
    const movie = Categories[0] === "Movie", sport = /event/.test(Categories[0]);
    out.push({ Time: t, Duration: d, Title: title, EpisodeTitle: k % 2 || movie || sport ? "" : `Episode ${100 + k}`, Categories, Genres,
      Tags: i % 4 ? ["HD 1080i", "CC"] : ["CC"], Summary: `${title} on channel ${i}.`,
      ...(movie || sport || k % 2 ? {} : { SeasonNumber: 3, EpisodeNumber: 100 + k }),
      ...(DEMO ? { Image: `http://localhost:${port}/demo/art/${encodeURIComponent(title)}.svg` } : {}) });
    t += d;
  }
  return out;
}
// DEMO=1 (for the README's screenshots): every channel gets a drawn logo and every show drawn artwork
const DEMO = process.env.DEMO === "1";
const PALETTE = [["#e2574c", "#8a2a3b"], ["#3d7be0", "#1d3a7a"], ["#2fa37a", "#16533f"], ["#e0a63d", "#7a4b16"], ["#8a5be0", "#3b2378"], ["#e05ba6", "#6e1f4c"], ["#3db7c8", "#165560"]];
const esc = t => String(t).replace(/[<&>"]/g, c => ({ "<": "&lt;", "&": "&amp;", ">": "&gt;", '"': "&quot;" })[c]);
function artSvg(title, i) {
  const [a, b] = PALETTE[i % PALETTE.length], words = String(title).split(" "), lines = [];
  for (const w of words) { const l = lines[lines.length - 1]; if (l && (l + " " + w).length <= 14) lines[lines.length - 1] = l + " " + w; else lines.push(w); }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
    `<rect width="400" height="300" fill="url(#g)"/><circle cx="330" cy="60" r="110" fill="#fff" opacity=".08"/><circle cx="60" cy="280" r="90" fill="#000" opacity=".12"/>` +
    lines.slice(0, 3).map((l, k) => `<text x="28" y="${206 - (lines.slice(0, 3).length - 1 - k) * 40}" font-family="Helvetica, Arial, sans-serif" font-weight="800" font-size="36" fill="#fff">${esc(l)}</text>`).join("") + `</svg>`;
}
function logoSvg(name, i) {
  const [a] = PALETTE[i % PALETTE.length], t = String(name).replace(/ (TV|Network)$/, "").slice(0, 10);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><rect x="6" y="24" width="108" height="42" rx="10" fill="${a}"/>` +
    `<text x="60" y="52" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="800" font-size="${t.length > 6 ? 15 : 20}" fill="#fff">${esc(t)}</text></svg>`;
}
// logos as a real export has them: on this DVR, on another server, or none
const logo = (n, i) => DEMO ? `http://localhost:${port}/demo/logo/${i}.svg` : i % 3 === 0 ? `http://localhost:${port}/tmc/logos/${n}.png` : i % 3 === 1 ? `http://127.0.0.1:${port}/tmc/other/${n}.png` : "";
const lineup = channels.map(([n, name], i) => ({ GuideNumber: n, GuideName: name, Logo: logo(n, i), ...(["2.1", "7.1", "6010"].includes(n) ? { Favorite: 1 } : {}), ...(i % 4 ? { HD: 1 } : {}) }));
lineup.push({ GuideNumber: "1.1", GuideName: "MASH", ID: "virtual-2" });
lineup.push({ GuideNumber: "99", GuideName: "Hidden one", Hidden: 1 });
// a channel's ChannelID in the guide is its ID, or its number when it has none (as collections name it)
const guide = channels.map(([n, name], i) => ({ Channel: { Number: n, Name: name, Image: logo(n, i), ChannelID: n, DeviceID: i < 5 ? "HDHR" : "TVE" }, Airings: airings(i) }));
// a virtual channel: recording 1050 airing since 10 minutes ago, its commercials cut out (2 min of them in the first 5)
guide.push({ Channel: { Number: "1.1", Name: "MASH", ChannelID: "virtual-2", DeviceID: "VIRTUAL", Image: "" },
  Airings: [{ Time: Math.floor(now / 1000) - 600, Duration: 1500, Title: "M*A*S*H", EpisodeTitle: "Payday", Source: "virtual/file/1050" }] });
const files = { 1050: { ID: "1050", Duration: 1800, Commercials: [60, 120, 240, 300, 1200, 1260] } };
const recs = [];
const recShows = [["The Great British Baking Show", 4], ["Jeopardy!", 6], ["Antiques Roadshow", 3], ["The Fugitive", 1], ["Chopped", 2], ["Below Deck", 5]];
if (process.env.LOTS === "1") for (let k = 0; k < 150; k++) recShows.push([`Show number ${k}`, 1 + (k % 6)]);
let id = 1000;
for (const [title, n] of recShows) for (let e = 0; e < n; e++) {
  id++;
  recs.push({ id: String(id), show_id: "s" + title.length, image_url: `http://localhost:${port}/tmc/art/${title.length}.png`, title, episode_title: n > 1 ? `Episode ${e + 1}` : null, duration: 3600 + (id % 3) * 1800,
    playback_time: e === 0 ? 900 : 0, watched: e === 2, created_at: (now - (id % 40) * 86400000 / 3), thumbnail_url: `http://localhost:${port}/dvr/files/${id}/thumb.jpg` });
}
recs.push({ id: "1999", title: "Deleted thing", deleted: true });
if (DEMO) recs.forEach((r, k) => { if (r.title && !r.deleted) { r.image_url = `http://localhost:${port}/demo/art/${encodeURIComponent(r.title)}.svg`; r.thumbnail_url = `http://localhost:${port}/demo/art/${encodeURIComponent(r.title)}.svg?ep=${k}`; } });
// a season of a series, and a stream link: an imported .strmlnk that points at a streaming service's web page
recs.push({ id: "1201", show_id: "s77", title: "Slow Horses", season_number: 2, episode_number: 3, episode_title: "From Upshott with Love", duration: 3000, playback_time: 0, watched: false, created_at: now - 3600000, path: "/shares/DVR/TV/Slow Horses/Slow Horses S02E03.mpg" });
recs.push({ id: "1202", show_id: "s88", title: "Stick", season_number: 2, episode_number: 6, episode_title: "Jung and the Restless", tags: ["Apple TV+"], playback_time: 0, watched: false, created_at: now - 7200000, path: "/shares/DVR/Imports/TV/slm/Stick (2025)/Season 02/S02E06.strmlnk" });
files[1202] = { ID: "1202", Path: "slm/Stick (2025)/Season 02/S02E06.strmlnk", Duration: 0, StreamLinks: ["https://tv.example.com/episode/stick-s2e6"] };
files[1203] = { ID: "1203", Path: "slm/x.strmlnk", StreamLinks: ["javascript:alert(1)"] };
// a stream link with no service tag: the page names it from the link's address
recs.push({ id: "1204", show_id: "s99", title: "Wednesday", season_number: 1, episode_number: 1, episode_title: "Wednesday's Child Is Full of Woe", tags: ["HD"], playback_time: 0, watched: false, created_at: now - 9000000, path: "/shares/DVR/Imports/TV/Wednesday/Season 01/S01E01.strmlnk" });
files[1204] = { ID: "1204", Path: "Wednesday/Season 01/S01E01.strmlnk", StreamLinks: ["https://www.netflix.com/watch/81231974"] };

// The DVR's event stream, and two test hooks: /test/emit?type=… sends an event; /test/add-channel adds a channel
const listeners = new Set();
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  const json = d => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
  if (p === "/dvr/events/subscribe") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`{"Type":"hello", "Version":"mock"}\n`); listeners.add(res); req.on("close", () => listeners.delete(res));   // bare JSON lines, as Channels DVR sends them
    return;
  }
  if (p === "/test/emit") { for (const l of listeners) l.write(JSON.stringify({ Type: u.searchParams.get("type"), Name: "x" }) + "\n"); return json({ sent: listeners.size }); }
  if (p === "/test/add-channel") { channels.push(["777", "Added Later", ""]); return json({ ok: true }); }
  if (p === "/devices") return json([{ DeviceID: "TVE", FriendlyName: "TVE" }]);
  if (p === "/devices/ANY/channels") return json(lineup);
  if (p === "/devices/ANY/guide") return json(guide);
  // the apps' Live TV settings: Favorites and All Channels on, HD off; two of three collections shown, in this order
  if (p === "/dvr/clients/settings/global") return json({ "general.showfavoritesfilter": "true", "general.showallchannelsfilter": "true",
    "general.showhdchannelsfilter": "false", "general.showrecentsfilter": "true", "serverside.channelcollections": "3,1,9" });
  if (p === "/dvr/collections/channels") return json([
    { slug: "1", name: "Sports", items: [], categories: ["Sports"] },
    { slug: "2", name: "Not shown", items: ["2.1"] },
    { slug: "3", name: "News & Weather", items: ["13.1", "6002"], genres: ["News"], excluded_sources: ["HDHR"] },
  ]);
  if (p === "/api/v1/all") return json(DEMO ? recs.map(r => r.title && !r.deleted && !r.image_url ? { ...r, image_url: `http://localhost:${port}/demo/art/${encodeURIComponent(r.title)}.svg` } : r) : recs);
  if (DEMO && p.startsWith("/demo/")) {
    const m = /^\/demo\/(logo|art)\/(.+)\.svg$/.exec(p);
    if (m) { res.writeHead(200, { "Content-Type": "image/svg+xml" });
      const key = decodeURIComponent(m[2]), i = m[1] === "logo" ? Number(key) : [...key].reduce((h, c) => h + c.charCodeAt(0), 0);
      return res.end(m[1] === "logo" ? logoSvg(channels[i] ? channels[i][1] : "TV", i) : artSvg(key, i)); }
  }
  if (p === "/devices/ANY/channels.m3u") {   // the DVR's own address for itself, and a token as some DVRs add
    res.writeHead(200, { "Content-Type": "application/x-mpegurl" });
    return res.end("#EXTM3U\n\n" + channels.map(([n, name], i) => `#EXTINF:-1 channel-id="${n}" tvg-id="${n}" tvg-chno="${n}" tvg-logo="${logo(n, i)}" tvc-guide-stationid="${50000 + i}" tvg-name="${name.toUpperCase()}" group-title="${i < 5 ? "Favorites" : "HD"}",${name}\nhttp://192.0.2.10:8089/devices/ANY/channels/${n}/stream.mpg?format=ts&token=abc\n`).join("\n"));
  }
  if (p === "/dvr/files") return json(Object.values(files));
  const fm = /^\/dvr\/files\/(\d+)$/.exec(p);
  if (fm && files[fm[1]]) return json(files[fm[1]]);
  if (/^\/(tmc\/|dvr\/files\/\d+\/thumb)/.test(p)) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(p.startsWith("/tmc/logos/") ? DARK : p.startsWith("/tmc/other/") ? WHITE : png);
  }
  if (p === "/dvr/files/1001/info.json") return json({ secret: true });
  res.writeHead(404); res.end("not found");
}).listen(port, () => console.log("mock DVR on", port));
