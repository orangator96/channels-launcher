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
const shows = ["Evening News", "Jeopardy!", "The Great British Baking Show", "Monday Night Football", "Antiques Roadshow",
  "Anderson Cooper 360", "SportsCenter", "College Basketball", "House Hunters", "Chopped", "Pawn Stars", "NBA Basketball",
  "Below Deck", "SpongeBob SquarePants", "The Fugitive"];
const lengths = [30, 30, 60, 180, 60, 60, 60, 120, 30, 60, 30, 150, 60, 30, 120];
function airings(i) {
  const out = []; let t = hour - 3600 + (i % 3) * 900;
  for (let k = 0; t < hour + 8 * 3600; k++) {
    const d = (k === 0 ? lengths[i] : lengths[(i + k) % lengths.length]) * 60;
    out.push({ Time: t, Duration: d, Title: k === 0 ? shows[i] : shows[(i + k) % shows.length], EpisodeTitle: k % 2 ? "" : `Episode ${100 + k}` });
    t += d;
  }
  return out;
}
// logos as a real export has them: on this DVR, on another server, or none
const logo = (n, i) => i % 3 === 0 ? `http://localhost:${port}/tmc/logos/${n}.png` : i % 3 === 1 ? `http://127.0.0.1:${port}/tmc/other/${n}.png` : "";
const lineup = channels.map(([n, name], i) => ({ GuideNumber: n, GuideName: name, Logo: logo(n, i) }));
lineup.push({ GuideNumber: "1.1", GuideName: "MASH", ID: "virtual-2" });
lineup.push({ GuideNumber: "99", GuideName: "Hidden one", Hidden: 1 });
const guide = channels.map(([n, name], i) => ({ Channel: { Number: n, Name: name, Image: logo(n, i), ChannelID: `c${i}`, DeviceID: "TVE" }, Airings: airings(i) }));
// a virtual channel: recording 1050 airing since 10 minutes ago, its commercials cut out (2 min of them in the first 5)
guide.push({ Channel: { Number: "1.1", Name: "MASH", ChannelID: "virtual-2", DeviceID: "VIRTUAL", Image: "" },
  Airings: [{ Time: Math.floor(now / 1000) - 600, Duration: 1500, Title: "M*A*S*H", EpisodeTitle: "Payday", Source: "virtual/file/1050" }] });
const files = { 1050: { ID: "1050", Duration: 1800, Commercials: [60, 120, 240, 300, 1200, 1260] } };
const recs = [];
const recShows = [["The Great British Baking Show", 4], ["Jeopardy!", 6], ["Antiques Roadshow", 3], ["The Fugitive", 1], ["Chopped", 2], ["Below Deck", 5]];
let id = 1000;
for (const [title, n] of recShows) for (let e = 0; e < n; e++) {
  id++;
  recs.push({ id: String(id), show_id: "s" + title.length, image_url: `http://localhost:${port}/tmc/art/${title.length}.png`, title, episode_title: n > 1 ? `Episode ${e + 1}` : null, duration: 3600 + (id % 3) * 1800,
    playback_time: e === 0 ? 900 : 0, watched: e === 2, created_at: (now - (id % 40) * 86400000 / 3), thumbnail_url: `http://localhost:${port}/dvr/files/${id}/thumb.jpg` });
}
recs.push({ id: "1999", title: "Deleted thing", deleted: true });
// a season of a series, and a stream link: an imported .strmlnk that points at a streaming service's web page
recs.push({ id: "1201", show_id: "s77", title: "Slow Horses", season_number: 2, episode_number: 3, episode_title: "From Upshott with Love", duration: 3000, playback_time: 0, watched: false, created_at: now - 3600000, path: "/shares/DVR/TV/Slow Horses/Slow Horses S02E03.mpg" });
recs.push({ id: "1202", show_id: "s88", title: "Stick", season_number: 2, episode_number: 6, episode_title: "Jung and the Restless", tags: ["Apple TV+"], playback_time: 0, watched: false, created_at: now - 7200000, path: "/shares/DVR/Imports/TV/slm/Stick (2025)/Season 02/S02E06.strmlnk" });
files[1202] = { ID: "1202", Path: "slm/Stick (2025)/Season 02/S02E06.strmlnk", Duration: 0, StreamLinks: ["https://tv.example.com/episode/stick-s2e6"] };
files[1203] = { ID: "1203", Path: "slm/x.strmlnk", StreamLinks: ["javascript:alert(1)"] };
// a stream link with no service tag: the page names it from the link's address
recs.push({ id: "1204", show_id: "s99", title: "Wednesday", season_number: 1, episode_number: 1, episode_title: "Wednesday's Child Is Full of Woe", tags: ["HD"], playback_time: 0, watched: false, created_at: now - 9000000, path: "/shares/DVR/Imports/TV/Wednesday/Season 01/S01E01.strmlnk" });
files[1204] = { ID: "1204", Path: "Wednesday/Season 01/S01E01.strmlnk", StreamLinks: ["https://www.netflix.com/watch/81231974"] };

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  const json = d => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
  if (p === "/devices") return json([{ DeviceID: "TVE", FriendlyName: "TVE" }]);
  if (p === "/devices/ANY/channels") return json(lineup);
  if (p === "/devices/ANY/guide") return json(guide);
  if (p === "/api/v1/all") return json(recs);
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
