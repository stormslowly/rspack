const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { rspack, sources } = require(path.join(process.env.RSPACK_CORE, "dist/index.js"));

async function main() {
  const [engine, scenario, expected] = process.argv.slice(2);
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "template-manifest-")));
  const dir = path.join(project, "templates");
  const listed = path.join(dir, "sub");
  const leaf = path.join(listed, "page.html");
  const keep = path.join(dir, "keep.txt");
  const slow = path.join(project, "other");
  fs.mkdirSync(slow);
  for (let i=0; i<600; i++) fs.writeFileSync(path.join(slow, String(i)), "");
  const output = path.join(project, "out");
  fs.mkdirSync(listed, { recursive: true });
  fs.writeFileSync(leaf, "");
  fs.writeFileSync(keep, "");
  fs.writeFileSync(path.join(project, "entry.js"), "module.exports=0;");
  const aged = (Date.now() - 60000) / 1000;
  for (const file of [leaf, keep, listed, dir, path.join(project, "entry.js")]) fs.utimesSync(file, aged, aged);

  await delay(2300);
  let entered, allowRead;
  const started = new Promise(resolve => { entered = resolve; });
  const mayRead = new Promise(resolve => { allowRead = resolve; });
  let cached, firstRead, release, error;
  const read = new Promise(resolve => { firstRead = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const snapshots = [], builds = [];
  const compiler = rspack({
    context: project, mode: "development", entry: "./entry.js", cache: false, devtool: false,
    experiments: { nativeWatcher: engine === "native" },
    output: { path: output, filename: "app.js" },
    plugins: [{
      apply(compiler) {
        compiler.hooks.thisCompilation.tap("Manifest", compilation => {
          compilation.hooks.processAssets.tapPromise("Manifest", async () => {
            compilation.contextDependencies.add(dir);
            compilation.contextDependencies.add(slow);
            if (!cached) { entered(); await mayRead; }
            const safeTime = compiler.contextTimestamps?.get(dir)?.safeTime;
            const changed = compiler.modifiedFiles?.has(dir) ?? false;
            snapshots.push({ safeTime, changed, lastRead: cached?.readAt });
            if (!cached || safeTime == null || safeTime >= cached.readAt) {
              const readAt = Date.now();
              const files = fs.readdirSync(listed).filter(s => s.endsWith(".html")).sort();
              cached = { readAt, text: files.join(",") || "EMPTY" };
            }
            if (snapshots.length === 1) { firstRead(); await gate; }
            compilation.emitAsset("manifest.txt", new sources.RawSource(cached.text));
          });
        });
      },
    }],
  });
  let deletionPlanned = false, deleted = false, childArmed, childScanStarted = false;
  const ino = BigInt(fs.statSync(listed, {bigint: true}).ino).toString(16);
  function isArmed() {
    for (const name of fs.readdirSync("/proc/self/fdinfo")) {
      try {
        const text = fs.readFileSync("/proc/self/fdinfo/"+name, "utf8");
        if (text.split("\n").some(line => line.startsWith("inotify ") && line.includes("ino:"+ino+" "))) return true;
      } catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    return false;
  }
  function remove() {
    if (deleted) return;
    childArmed = isArmed();
    fs.unlinkSync(leaf);
    deleted = true;
  }
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  function ignored(name) {
    if (name === listed && !deletionPlanned) {
      deletionPlanned = true;
      if (scenario === "during" || scenario === "delete-only") setTimeout(remove, 40);
    }
    if (path.dirname(name) === listed) {
      childScanStarted = true;
      if (scenario === "armed" && name === leaf && !deleted) remove();
    }
    if (path.dirname(name) === slow) Atomics.wait(sleep, 0, 0, 1);
    return false;
  }
  const watching = compiler.watch({ aggregateTimeout: 550, followSymlinks: false, ignored }, (err, stats) => {
    if (err || stats.hasErrors()) { error = err || Error(stats.toString()); return; }
    builds.push(fs.readFileSync(path.join(output, "manifest.txt"), "utf8"));
  });
  async function until(check) {
    const limit = Date.now() + 12000;
    while (!check()) {
      if (error) throw error;
      assert.ok(Date.now() < limit, JSON.stringify({builds, snapshots}));
      await delay(20);
    }
  }
  try {
    await started;
    await delay(120);
    if (scenario !== "delete-only" && scenario !== "armed") fs.writeFileSync(keep, "updated");
    await delay(300);
    allowRead();
    await read;
    await delay(120);
    if (scenario === "before") remove();
    release();
    if (expected === "observe") {
      await until(() => builds.length > 0);
      await delay(3500);
    } else {
      await until(() => builds.length >= 2);
    }
    const second = builds.length > 1 ? snapshots[1] : null;
    if (second) {
      assert.equal(second.changed, true);
      assert.equal(typeof second.safeTime, "number");
    }
    const beforeControl = builds.slice();
    fs.writeFileSync(path.join(dir, "control.txt"), "");
    const disk = fs.readdirSync(listed).filter(s => s.endsWith(".html")).sort().join(",") || "EMPTY";
    await until(() => builds.length > beforeControl.length && builds.at(-1) === disk);
    console.log(JSON.stringify({ engine, scenario, deleted, childArmed, childScanStarted, second, beforeControl, control: builds.at(-1) }));
    assert.ok(deleted);
    if (scenario === "armed") assert.equal(childArmed, true);
    if (scenario === "delete-only") assert.equal(childArmed, false);
    if (expected !== "observe") assert.equal(beforeControl[1], expected);
  } finally {
    allowRead(); release();
    await new Promise(resolve => watching.close(resolve));
    await new Promise(resolve => compiler.close(resolve));
    fs.rmSync(project, {recursive:true});
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
