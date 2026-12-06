import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const { NativeWatcher } = require(path.resolve(process.env.RSPACK_BINDING));
assert.equal(process.platform, "win32");

async function trial(spelling) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "rspack-context-"));
  const root = path.join(project, "data");
  const child = path.join(root, "d");
  const leaf = path.join(child, "value.txt");
  fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(leaf, "OLD");
  const logical = spelling === "plain" ? root : project + "\\.\\data";
  assert.equal(fs.realpathSync(logical), fs.realpathSync(root));
  await delay(2600);
  const start = Date.now();
  assert.equal(fs.readFileSync(leaf, "utf8"), "OLD");
  await delay(100);
  fs.writeFileSync(leaf, "NEW");
  assert.ok(fs.statSync(leaf).mtimeMs >= start);
  const watcher = new NativeWatcher({ aggregateTimeout: 30, followSymlinks: false });
  const changes = [];
  let error;
  try {
    watcher.watch([[],[]], [[logical],[]], [[],[]], BigInt(start),
      (err, result) => {
        if (err) error = err;
        else changes.push(...result.changedFiles);
      }, () => {});
    await delay(1700);
    if (error) throw error;
    const rows = watcher.collectTimeInfoEntries().fileTimestamps.entries;
    const scanned = rows.some(row => path.normalize(row.path) === leaf);
    const notified = changes.some(name => path.normalize(name) === root);
    changes.length = 0;
    fs.writeFileSync(leaf, "CONTROL");
    const end = Date.now() + 4000;
    while (!changes.some(name => path.normalize(name) === root) && Date.now() < end) {
      if (error) throw error;
      await delay(25);
    }
    return { spelling, scanned, notified, live: changes.some(name => path.normalize(name) === root) };
  } finally {
    await watcher.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
}
const results = [];
for (const spelling of ["plain", "dot"]) {
  const result = await trial(spelling);
  console.log(JSON.stringify(result));
  results.push(result);
}
const expectedDot = process.argv[2] === "notify";
for (const result of results) {
  assert.equal(result.scanned, true, "file was scanned");
  assert.equal(result.live, true, "later edit notified root");
  assert.equal(result.notified, result.spelling === "plain" || expectedDot, "pre-registration edit");
}
