#!/usr/bin/env node
// Builds the standalone app: one program with Node, the server and the page inside, for the platform this runs on.
//   node scripts/build-app.js            -> dist/channels-launcher(.exe)
// Uses Node's single executable applications (https://nodejs.org/api/single-executable-applications.html), so it
// needs Node 22+, and npx to fetch the two build-time tools (esbuild, postject); the app itself still has no packages.
"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path");

const root = path.join(__dirname, "..");
const dist = path.join(root, "dist");
const win = process.platform === "win32", mac = process.platform === "darwin";
const out = path.join(dist, "channels-launcher" + (win ? ".exe" : ""));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", shell: win });

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

// 1. One script: a single executable can only require Node's own modules, so src/dvr_io.js goes in with server.js.
run("npx", ["--yes", "esbuild@0.28", "server.js", "--bundle", "--platform=node", "--target=node22", "--format=cjs",
  "--outfile=dist/launcher.js", "--log-level=warning"]);

// 2. The blob Node runs from, with the page as an asset.
fs.writeFileSync(path.join(dist, "sea-config.json"), JSON.stringify({
  main: "dist/launcher.js",
  output: "dist/sea-prep.blob",
  disableExperimentalSEAWarning: true,
  assets: { "index.html": "src/index.html" },
}, null, 2));
run(process.execPath, ["--experimental-sea-config", "dist/sea-config.json"]);

// 3. A copy of this Node with the blob injected.
fs.copyFileSync(process.execPath, out);
fs.chmodSync(out, 0o755);
if (mac) run("codesign", ["--remove-signature", out]);
run("npx", ["--yes", "postject@1.0.0-alpha.6", out, "NODE_SEA_BLOB", "dist/sea-prep.blob",
  "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2", ...(mac ? ["--macho-segment-name", "NODE_SEA"] : [])]);
if (mac) run("codesign", ["--sign", "-", out]); // ad hoc: Apple silicon won't run an unsigned program at all

for (const f of ["launcher.js", "sea-config.json", "sea-prep.blob"]) fs.rmSync(path.join(dist, f));
console.log(`Built ${path.relative(root, out)} (${(fs.statSync(out).size / 1048576).toFixed(0)} MB)`);
