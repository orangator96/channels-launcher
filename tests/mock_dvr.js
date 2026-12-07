// A pretend Channels DVR for tests and screenshots: a lineup, a guide that starts at the current hour, recordings,
// the channel playlist export and a few images. node tests/mock_dvr.js [port]
"use strict";
const http = require("node:http");
const port = Number(process.argv[2] || 18089);
const now = Date.now(), hour = Math.floor(now / 3600000) * 3600;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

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
const lineup = channels.map(([n, name], i) => ({ GuideNumber: n, GuideName: name, Logo: i % 3 === 0 ? `/tmc/logos/${n}.png` : i % 3 === 1 ? `https://tmsimg.fancybits.co/assets/s${i}_ll.png?w=360&h=270` : "", ID: `c${i}` }));
lineup.push({ GuideNumber: "3000", GuideName: "My Virtual", ID: "virtual-1", DeviceID: "VIRTUAL" });
lineup.push({ GuideNumber: "99", GuideName: "Hidden one", ID: "h", Hidden: 1 });
const guide = channels.map(([n, name], i) => ({ Channel: { Number: n, Name: name, Image: "" }, Airings: airings(i) }));
const recs = [];
const recShows = [["The Great British Baking Show", 4], ["Jeopardy!", 6], ["Antiques Roadshow", 3], ["The Fugitive", 1], ["Chopped", 2], ["Below Deck", 5]];
let id = 1000;
for (const [title, n] of recShows) for (let e = 0; e < n; e++) {
  id++;
  recs.push({ id: String(id), show_id: "s" + title.length, image_url: `/tmc/art/${title.length}.png`, title, episode_title: n > 1 ? `Episode ${e + 1}` : null, duration: 3600 + (id % 3) * 1800,
    playback_time: e === 0 ? 900 : 0, watched: e === 2, created_at: (now - (id % 40) * 86400000 / 3), thumbnail_url: `/dvr/files/${id}/thumb.jpg` });
}
recs.push({ id: "1999", title: "Deleted thing", deleted: true });

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  const json = d => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
  if (p === "/devices") return json([{ DeviceID: "TVE", FriendlyName: "TVE" }]);
  if (p === "/devices/ANY/channels") return json(lineup);
  if (p === "/devices/ANY/guide") return json(guide);
  if (p === "/api/v1/all") return json(recs);
  if (p === "/devices/ANY/channels.m3u") {
    res.writeHead(200, { "Content-Type": "audio/x-mpegurl" });
    return res.end("#EXTM3U\n" + channels.map(([n, name]) => `#EXTINF:-1 channel-id="${n}" channel-number="${n}" tvg-chno="${n}",${name}\nhttp://localhost:${port}/devices/ANY/channels/${n}/stream.mpg?format=ts&token=abc`).join("\n") + "\n");
  }
  if (p.startsWith("/tmsimg/") && u.searchParams.get("w") !== "360") { res.writeHead(400); return res.end(); }
  if (/^\/(tmc\/|tmsimg\/|dvr\/files\/\d+\/thumb)/.test(p)) { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(png); }
  if (p === "/dvr/files/1001/info.json") return json({ secret: true });
  res.writeHead(404); res.end("not found");
}).listen(port, () => console.log("mock DVR on", port));
