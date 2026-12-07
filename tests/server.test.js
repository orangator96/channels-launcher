// npm test   Unit checks of the playlist and image rules, then the app against tests/mock_dvr.js.
"use strict";
const test = require("node:test"), assert = require("node:assert"), { spawn } = require("node:child_process"), path = require("node:path");
const { parseExport, playlist, fileName, IMAGE_PATH, IMAGE_QUERY } = require("../server.js");

test("reads stream addresses from the DVR's channel export", () => {
  const m = parseExport('#EXTM3U\n#EXTINF:-1 channel-id="a" tvg-chno="2.1",WCBS\nhttp://d:8089/devices/ANY/channels/2.1/stream.mpg?format=ts&t=x\n' +
    '#EXTINF:-1 channel-number="6010",ESPN\r\nhttp://d:8089/devices/ANY/channels/6010/stream.mpg\n#EXTINF:-1,No number\nhttp://d/x/stream.mpg\n');
  assert.equal(m.get("2.1"), "http://d:8089/devices/ANY/channels/2.1/stream.mpg?format=ts&t=x");
  assert.equal(m.get("6010"), "http://d:8089/devices/ANY/channels/6010/stream.mpg");
  assert.equal(m.size, 2);
});
test("playlists: one entry, a resume point only for recordings that have one", () => {
  assert.equal(playlist("A, B\nC", "http://x/s.mpg", 0), "#EXTM3U\n#EXTINF:-1,A B C\nhttp://x/s.mpg\n");
  assert.match(playlist("Show", "http://x/s.mpg", 95.7), /#EXTVLCOPT:start-time=95\n/);
  assert.equal(fileName('Jeopardy! "x"/y'), "Jeopardy x y.m3u");
  assert.equal(fileName(""), "Channels.m3u");
});
test("image proxy: DVR image paths only", () => {
  for (const ok of ["/dvr/files/12/thumb.jpg", "/tmc/Images/abc.png", "/images/logo.png", "/tmsimg/assets/p1_b_h9_ab.jpg"]) assert.ok(IMAGE_PATH.test(ok), ok);
  assert.ok(IMAGE_QUERY.test("w=360&h=270")); assert.ok(!IMAGE_QUERY.test("w=360&x=http://evil")); assert.ok(!IMAGE_QUERY.test("a=1&b=2&c=3&d=4&e=5&f=6&g=7"));
  for (const bad of ["/devices/ANY/channels", "/dvr/files/12", "/dvr/files/12/x/y", "//evil/x.png", "/dvr/settings"]) assert.ok(!IMAGE_PATH.test(bad), bad);
});

test("against a mock DVR", async t => {
  const dvrPort = 18000 + Math.floor(Math.random() * 900), appPort = dvrPort + 1000;
  const kids = [spawn(process.execPath, [path.join(__dirname, "mock_dvr.js"), String(dvrPort)]),
    spawn(process.execPath, [path.join(__dirname, "..", "server.js"), `localhost:${dvrPort}`, "--port", String(appPort)], { env: { ...process.env, DATA_DIR: require("node:os").tmpdir() } })];
  t.after(() => kids.forEach(k => k.kill()));
  const B = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 50; i++) { try { await fetch(B + "/api/status"); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const get = (p, h) => fetch(B + p, { headers: h });

  assert.ok((await (await get("/api/lineup")).json()).length > 10);
  assert.ok(Array.isArray(await (await get("/api/guide")).json()));
  const recs = await (await get("/api/recordings")).json();
  assert.ok(recs.some(r => r.title === "Jeopardy!"));

  const live = await get("/play/live/6010.m3u?title=ESPN");
  assert.equal(live.headers.get("content-disposition"), 'attachment; filename="ESPN.m3u"');
  assert.match(await live.text(), /channels\/6010\/stream\.mpg\?format=ts&token=abc/);   // the export's address, token and all

  // a DVR known here as localhost is, for the viewer's player, the host they opened this page on
  const u = await new Promise((resolve, reject) => require("node:http").get(B + "/play/rec/1002?as=url", { headers: { Host: "tvbox.local:8190" } }, r => {
    let s = ""; r.on("data", c => s += c); r.on("end", () => resolve(JSON.parse(s)));
  }).on("error", reject));   // fetch() ignores a Host header
  assert.equal(u.url, `http://tvbox.local:${dvrPort}/dvr/files/1002/stream.mpg?format=ts`);

  assert.equal((await get("/play/live/..%2F..%2Fx.m3u")).status, 400);
  assert.equal((await get("/play/rec/12a")).status, 400);
  assert.equal((await get("/img?path=" + encodeURIComponent("/dvr/files/1001/thumb.jpg"))).status, 200);
  assert.equal((await get("/img?path=" + encodeURIComponent("/dvr/files/1001/info.json"))).status, 404);   // not an image
  assert.equal((await get("/img?path=" + encodeURIComponent("/devices/ANY/channels"))).status, 404);
  assert.equal((await get("/img?path=" + encodeURIComponent("/tmsimg/assets/s1_ll.png?w=360&h=270"))).status, 200);   // the DVR's Gracenote copy, size kept
  assert.equal((await get("/img?path=" + encodeURIComponent("/tmsimg/assets/s1_ll.png?w=360&q=http://x"))).status, 404);
});
