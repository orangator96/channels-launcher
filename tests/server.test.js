// npm test   Unit checks of the export reader, playlists and virtual-channel offsets, then the app against tests/mock_dvr.js.
"use strict";
const test = require("node:test"), assert = require("node:assert"), { spawn } = require("node:child_process"), path = require("node:path");
const { parseExport, virtualOffset, playlist, xspf, fileName } = require("../server.js");

test("reads the DVR's playlist export: number, name, logo, group, stream address", () => {
  const ch = parseExport('#EXTM3U\n\n#EXTINF:-1 channel-id="2.1" tvg-chno="2.1" tvg-logo="https://x/a.png?w=360&h=270" tvg-name="WDTNDT" group-title="Favorites",NBC, Inc\n' +
    'http://d:8089/devices/ANY/channels/2.1/stream.mpg?format=ts&t=x\n\n#EXTINF:-1 channel-number="6010",ESPN\r\nhttp://d:8089/devices/ANY/channels/6010/stream.mpg\n' +
    '#EXTINF:-1,No number\nhttp://d/x/stream.mpg\n#EXTINF:-1 tvg-chno="2.1",Duplicate\nhttp://d/dup/stream.mpg\n');
  assert.deepEqual(ch[0], { number: "2.1", name: "NBC, Inc", logo: "https://x/a.png?w=360&h=270", group: "Favorites", url: "http://d:8089/devices/ANY/channels/2.1/stream.mpg?format=ts&t=x" });
  assert.equal(ch[1].number, "6010"); assert.equal(ch[1].name, "ESPN"); assert.equal(ch[1].logo, "");
  assert.equal(ch.length, 2);
});
test("virtual channels: a point in the airing is later in the file, past the commercials already cut", () => {
  const c = [60, 120, 240, 300];
  assert.equal(virtualOffset(30, c), 30);       // before the first break
  assert.equal(virtualOffset(100, c), 160);     // past one 60 s break
  assert.equal(virtualOffset(400, c), 520);     // past both
  assert.equal(virtualOffset(100, null), 100);
  assert.equal(virtualOffset(-5, c), 0);
  assert.equal(virtualOffset(100, [60, 50, "x", 9]), 100);   // nonsense breaks are ignored
});
test("playlists: one entry, a start point only when there is one", () => {
  assert.equal(playlist("A, B\nC", "http://x/s.mpg", 0), "#EXTM3U\n#EXTINF:-1,A B C\nhttp://x/s.mpg\n");
  assert.match(playlist("Show", "http://x/s.mpg", 95.7), /#EXTVLCOPT:start-time=95\n/);
  assert.equal(fileName('Jeopardy! "x"/y'), "Jeopardy x y.m3u");
  assert.equal(fileName(""), "Channels.m3u");
  assert.equal(fileName("Show", "xspf"), "Show.xspf");
  // VLC's playlist: the address and title escaped, the start point in VLC's own option
  const x = xspf("Tom & Jerry <Live>", "http://d:8089/devices/ANY/channels/2.1/stream.mpg?format=ts&t=1", 754.2);
  assert.match(x, /<location>http:\/\/d:8089\/devices\/ANY\/channels\/2\.1\/stream\.mpg\?format=ts&amp;t=1<\/location>/);
  assert.match(x, /<title>Tom &amp; Jerry &lt;Live&gt;<\/title>/);
  assert.match(x, /<vlc:option>start-time=754<\/vlc:option>/);
  assert.doesNotMatch(xspf("A", "http://x/s", 0), /vlc:option/);
});

test("the DVR's event stream: bare JSON lines, as Channels DVR sends them, and standard server-sent events", () => {
  const { sseParser } = require("../src/dvr_io.js");
  const p = sseParser();
  assert.deepEqual(p('{"Type":"hello", "Version":"2026.10.24.0621"}\n{"Type":"devices.upd'), [{ Type: "hello", Version: "2026.10.24.0621" }]);
  assert.deepEqual(p('ated"}\n'), [{ Type: "devices.updated" }]);   // a line split across chunks
  assert.deepEqual(sseParser()('data: {"Type":"a"}\n\n: ping\n\ndata: {"Type":"b"}\n\n'), [{ Type: "a" }, { Type: "b" }]);
});

test("DVR events: sorted by what they change; activity and jobs change nothing", () => {
  const { eventKind } = require("../server.js");
  assert.equal(eventKind("activities.set"), null); assert.equal(eventKind("jobs.created"), null);
  assert.equal(eventKind("guide.updated"), "guide"); assert.equal(eventKind("programs.updated"), "guide");
  assert.equal(eventKind("files.created"), "recordings");
  assert.equal(eventKind("devices.updated"), "lineup"); assert.equal(eventKind("channel-collections.updated"), "lineup");
});

test("against a mock DVR", async t => {
  const dvrPort = 18000 + Math.floor(Math.random() * 900), appPort = dvrPort + 1000;
  const kids = [spawn(process.execPath, [path.join(__dirname, "mock_dvr.js"), String(dvrPort)]),
    spawn(process.execPath, [path.join(__dirname, "..", "server.js"), `localhost:${dvrPort}`, "--port", String(appPort)], { env: { ...process.env, DATA_DIR: require("node:os").tmpdir() } })];
  t.after(() => kids.forEach(k => k.kill()));
  const B = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 50; i++) { try { await fetch(B + "/api/status"); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const get = (p, o) => fetch(B + p, o);
  const viaHost = (p, host) => new Promise((resolve, reject) => require("node:http").get(B + p, { headers: { Host: host } }, r => {
    let s = ""; r.on("data", c => s += c); r.on("end", () => resolve(JSON.parse(s)));
  }).on("error", reject));   // fetch() ignores a Host header

  const chans = await (await get("/api/channels")).json();
  assert.equal(chans.length, 15);
  assert.deepEqual(Object.keys(chans[0]).sort(), ["group", "logo", "name", "number", "url"]);
  assert.match(chans[0].url, new RegExp(`^http://127\\.0\\.0\\.1:${dvrPort}/devices/ANY/channels/2\\.1/stream\\.mpg`));   // as the viewer reaches the DVR
  assert.ok(Array.isArray(await (await get("/api/guide")).json()));
  // the guide's filters, as the DVR's app settings have them: shown collections in its order, unknown slugs dropped
  const f = await (await get("/api/filters")).json();
  assert.deepEqual(f.builtins, { favorites: true, all: true, hd: false });
  assert.deepEqual(f.collections.map(c => c.name), ["News & Weather", "Sports"]);
  assert.deepEqual(f.collections[0].excluded_sources, ["HDHR"]);
  assert.deepEqual(f.favorites.sort(), ["2.1", "6010", "7.1"]);
  assert.ok(!f.favorites.includes("99"));
  const recs = await (await get("/api/recordings")).json();
  // a recording's preview picture is on the DVR, by the address this server reaches it by: the viewer gets theirs
  const viaTv = await viaHost("/api/recordings", "tv.example:8190");
  assert.match(viaTv.find(r => r.thumbnail_url).thumbnail_url, new RegExp(`^http://tv\\.example:${dvrPort}/dvr/files/`));
  assert.ok(recs.some(r => r.title === "Jeopardy!"));
  assert.equal(recs.find(r => r.id === "1204").link_host, "www.netflix.com");   // where a stream link goes
  assert.equal(recs.find(r => r.id === "1001").link_host, undefined);
  // a stream link's Open button goes to the streaming service's page, and only to a web address
  const link = await get("/link/1202", { redirect: "manual" });
  assert.equal(link.status, 302); assert.equal(link.headers.get("location"), "https://tv.example.com/episode/stick-s2e6");
  assert.equal((await get("/link/1203", { redirect: "manual" })).status, 404);
  assert.equal((await get("/link/1001", { redirect: "manual" })).status, 404);

  // live: the export's address and token, on the DVR as the viewer reaches it (the export names it 192.0.2.10)
  const live = await get("/play/live/6010.m3u?title=ESPN");
  assert.equal(live.headers.get("content-disposition"), 'attachment; filename="ESPN.m3u"');
  // (the DVR is localhost here, so the address is the one this request came in on)
  assert.match(await live.text(), new RegExp(`http://127\\.0\\.0\\.1:${dvrPort}/devices/ANY/channels/6010/stream\\.mpg\\?format=ts&token=abc`));
  assert.equal((await get("/play/live/1.1.m3u")).status, 404);   // not in the export (a virtual channel)
  const xr = await get("/play/rec/1002.xspf?title=Jeopardy!&start=90");
  assert.equal(xr.headers.get("content-disposition"), 'attachment; filename="Jeopardy.xspf"');
  assert.match(xr.headers.get("content-type"), /^application\/xspf\+xml/);
  assert.match(await xr.text(), /<vlc:option>start-time=90<\/vlc:option>/);

  // a DVR known here as localhost is, for the viewer's player, the host they opened this page on
  assert.equal((await viaHost("/play/rec/1002?as=url&start=90", "tvbox.local:8190")).url, `http://tvbox.local:${dvrPort}/dvr/files/1002/stream.mpg?format=ts`);
  assert.equal((await viaHost("/api/status", "tvbox.local:8190")).origin, `http://tvbox.local:${dvrPort}`);

  // virtual: aired 600 s ago with 2 min of commercials cut before then -> about 720 s into the file
  const v = await (await get(`/play/virtual/1050?as=url&aired=${Math.floor(Date.now() / 1000) - 600}`)).json();
  assert.match(v.url, /\/dvr\/files\/1050\/stream\.mpg/);
  assert.ok(v.start >= 718 && v.start <= 722, `start ${v.start}`);
  assert.match(await (await get(`/play/virtual/1050.m3u?aired=${Math.floor(Date.now() / 1000) - 600}`)).text(), /#EXTVLCOPT:start-time=7(19|2[0-2])\n/);

  assert.equal((await get("/play/live/..%2F..%2Fx.m3u")).status, 400);
  assert.equal((await get("/play/rec/12a")).status, 400);
  // logos: a copy of the ones the DVR lists (for the page's dark-logo check), nothing else
  const logo = chans.find(c => c.logo).logo;
  // a change on the DVR reaches an open page as it happens, and the channel list is read afresh: no polling
  const stream = await get("/api/events"), reader = stream.body.getReader(), dec = new TextDecoder();
  const nextMessage = async (ms = 6000) => {
    let text = ""; const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await Promise.race([reader.read(), new Promise(res => setTimeout(() => res(null), end - Date.now()))]);
      if (!r || r.done) break; text += dec.decode(r.value);
      const m = /data: (.*)\n\n/.exec(text); if (m) return JSON.parse(m[1]);
    }
    return null;
  };
  assert.equal((await nextMessage()).type, "hello");
  for (let i = 0; i < 50 && !(await (await fetch(`http://127.0.0.1:${dvrPort}/test/emit?type=ping`)).json()).sent; i++) await new Promise(r => setTimeout(r, 100));
  await (await get("/api/channels")).json();   // the list is now kept: a change on the DVR has to clear it
  await fetch(`http://127.0.0.1:${dvrPort}/test/add-channel`);
  await fetch(`http://127.0.0.1:${dvrPort}/test/emit?type=jobs.created`);
  await fetch(`http://127.0.0.1:${dvrPort}/test/emit?type=devices.updated`);
  // (connecting to the DVR sends one "everything" message first, which may land here: skip it)
  let msg; do { msg = await nextMessage(); } while (msg && !(msg.type === "changed" && msg.what.length === 1));
  assert.deepEqual(msg, { type: "changed", what: ["lineup"] });   // the jobs event in the same burst added nothing
  assert.ok((await (await get("/api/channels")).json()).some(c => c.number === "777"));
  reader.cancel();
  const lr = await get("/logo?u=" + encodeURIComponent(logo));
  assert.equal(lr.status, 200); assert.equal(lr.headers.get("content-type"), "image/png");
  assert.equal((await get("/logo?u=" + encodeURIComponent(`http://localhost:${dvrPort}/devices/ANY/channels`))).status, 404);
  assert.equal((await get("/logo?u=" + encodeURIComponent("http://example.com/x.png"))).status, 404);
});
