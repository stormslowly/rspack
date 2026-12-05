const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { rspack } = require(path.join(process.env.RSPACK_CORE, "dist/index.js"));

async function main() {
  const [engine, spelling, expected] = process.argv.slice(2);
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "deep-context-")));
  const root = path.join(project, "data");
  const leaf = path.join(root, "d", "value.txt");
  const logical = spelling === "dot" ? project + path.sep + "." + path.sep + "data" : root;
  assert.equal(fs.realpathSync(logical), fs.realpathSync(root));
  const entry = path.join(project, "entry.js");
  const loader = path.join(project, "loader.cjs");
  const bridge = path.join(project, "bridge.cjs");
  const out = path.join(project, "out");
  fs.mkdirSync(path.dirname(leaf), { recursive: true });
  fs.writeFileSync(leaf, "OLD");
  fs.writeFileSync(entry, "module.exports = 0;");
  fs.writeFileSync(bridge, "module.exports = {};");
  let release;
  let reads = 0;
  const gate = new Promise(resolve => { release = resolve; });
  require(bridge).read = () => { reads++; return gate; };
  fs.writeFileSync(loader, `
const fs = require("node:fs");
module.exports = function () {
  this.addContextDependency(${JSON.stringify(logical)});
  const value = fs.readFileSync(${JSON.stringify(leaf)}, "utf8");
  const done = this.async();
  require(${JSON.stringify(bridge)}).read().then(() => done(null, "module.exports=" + JSON.stringify(value)), done);
};`);
  await delay(1500);
  const compiler = rspack({
    mode: "development", cache: false, devtool: false, context: project, entry: "./entry.js",
    experiments: { nativeWatcher: engine === "native" },
    module: { rules: [{ test: /entry\.js$/, use: [loader] }] },
    output: { path: out, filename: "main.js", library: { type: "commonjs2" } },
  });
  const builds = [];
  let error, firstStart;
  const adapter = compiler.watchFileSystem;
  const watch = adapter.watch.bind(adapter);
  adapter.watch = function(files, dirs, missing, start, ...args) {
    assert.ok([...dirs].some(p => path.normalize(p) === root));
    if (!firstStart) console.log(JSON.stringify({logical, registered:[...dirs].filter(p => path.normalize(p) === root)}));
    assert.ok(!new Set(files).has(leaf));
    firstStart ??= start;
    return watch(files, dirs, missing, start, ...args);
  };
  const watching = compiler.watch({ aggregateTimeout: 25, followSymlinks: false }, (err, stats) => {
    if (err || stats.hasErrors()) { error = err || Error(stats.toString()); return; }
    const bundle = path.join(out, "main.js");
    delete require.cache[require.resolve(bundle)];
    builds.push(require(bundle));
  });
  async function until(predicate) {
    const end = Date.now() + 15000;
    while (!predicate()) {
      if (error) throw error;
      assert.ok(Date.now() < end, JSON.stringify({ builds, reads, firstStart }));
      await delay(10);
    }
  }
  try {
    await until(() => reads > 0);
    await delay(150);
    fs.writeFileSync(leaf, "NEW");
    release();
    await until(() => firstStart !== undefined && builds.length > 0);
    assert.ok(fs.statSync(leaf).mtimeMs > firstStart);
    await delay(3500);
    const beforeControl = builds.slice();
    fs.appendFileSync(entry, "\n// force a rebuild");
    await until(() => builds.length > beforeControl.length && builds.at(-1) === "NEW");
    console.log(JSON.stringify({ engine, spelling, beforeControl, afterControl: builds.at(-1) }));
    assert.equal(beforeControl.at(-1), expected);
  } finally {
    release();
    await new Promise(resolve => watching.close(resolve));
    await new Promise(resolve => compiler.close(resolve));
    fs.rmSync(project, { recursive: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
