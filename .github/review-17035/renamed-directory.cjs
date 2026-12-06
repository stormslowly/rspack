const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { rspack } = require(path.join(process.env.RSPACK_CORE, "dist/index.js"));

async function main() {
  const [engine, scenario, expected] = process.argv.slice(2);
  assert.ok(["fresh", "rename", "live"].includes(scenario));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rspack-optional-dir-"));
  const settings = path.join(root, "settings");
  const input = path.join(settings, "generated");
  const prepared = path.join(root, "staging");
  if (scenario !== "fresh") fs.mkdirSync(prepared);
  const entry = path.join(root, "entry.js");
  const loader = path.join(root, "loader.cjs");
  const bridgePath = path.join(root, "bridge.cjs");
  fs.mkdirSync(settings);
  fs.writeFileSync(entry, "module.exports = 0;");
  fs.writeFileSync(bridgePath, "module.exports = {};");
  const bridge = require(bridgePath);
  let release;
  const ready = new Promise((resolve) => { bridge.readMissing = resolve; });
  bridge.paused = new Promise((resolve) => { release = resolve; });
  fs.writeFileSync(loader, `
const fs = require("node:fs");
const bridge = require(${JSON.stringify(bridgePath)});
const input = ${JSON.stringify(input)};
module.exports = function () {
  try {
    const value = fs.readdirSync(input).join(",");
    this.addContextDependency(input);
    return "module.exports = " + JSON.stringify(value);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    this.addMissingDependency(input);
    bridge.readMissing();
    const done = this.async();
    bridge.paused.then(() => done(null, 'module.exports = "MISSING"'), done);
  }
};
`);
  const out = path.join(root, "dist");
  const compiler = rspack({
    mode: "development", context: root, entry: "./entry.js", cache: false, devtool: false,
    experiments: { nativeWatcher: engine === "native" },
    module: { rules: [{ test: /entry\.js$/, use: [loader] }] },
    output: { path: out, filename: "main.js", library: { type: "commonjs2" } },
  });
  let error;
  const builds = [];
  let watchStart;
  const adapter = compiler.watchFileSystem;
  const watch = adapter.watch.bind(adapter);
  adapter.watch = (files, dirs, missing, start, ...rest) => {
    if (new Set(missing).has(input)) watchStart = start;
    return watch(files, dirs, missing, start, ...rest);
  };
  const past = (Date.now() - 60000) / 1000;
  for (const file of [settings, entry, bridgePath, loader, root]) fs.utimesSync(file, past, past);
  await delay(2400);
  const watching = compiler.watch({ aggregateTimeout: 25, followSymlinks: false }, (err, stats) => {
    if (err || stats.hasErrors()) { error = err || Error(stats.toString()); return; }
    const bundle = path.join(out, "main.js");
    delete require.cache[require.resolve(bundle)];
    builds.push(require(bundle));
  });
  async function until(predicate) {
    const limit = Date.now() + 8000;
    while (!predicate()) {
      if (error) throw error;
      assert.ok(Date.now() < limit, JSON.stringify({ builds, watchStart }));
      await delay(10);
    }
  }
  try {
    let paused = false;
    ready.then(() => { paused = true; });
    await until(() => paused);
    await delay(100);
    if (scenario === "live") {
      release();
      await until(() => watchStart !== undefined);
      await delay(500);
    }
    const dir = scenario === "fresh" ? input : prepared;
    if (scenario === "fresh") fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "NEW"), "");
    if (scenario !== "fresh") fs.renameSync(prepared, input);
    release();
    await until(() => watchStart !== undefined);
    const stat = fs.statSync(input);
    assert.ok(stat.mtimeMs > watchStart);
    if (scenario !== "fresh") assert.ok(stat.birthtimeMs > 0 && stat.birthtimeMs < watchStart - 2000);
    await delay(2000);
    if (error) throw error;
    const beforeControl = builds.slice();
    fs.appendFileSync(entry, "\n// control");
    await until(() => builds.length > beforeControl.length && builds.at(-1) === "NEW");
    console.log(JSON.stringify({ engine, scenario, birthtime: stat.birthtimeMs, mtime: stat.mtimeMs, watchStart, beforeControl, afterControl: builds.at(-1) }));
    assert.equal(beforeControl.at(-1), expected);
  } finally {
    release();
    await new Promise((resolve) => watching.close(resolve));
    await new Promise((resolve) => compiler.close(resolve));

    fs.rmSync(root, { recursive: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
