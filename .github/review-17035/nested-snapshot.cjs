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
  const listed = scenario === "direct" ? dir : scenario === "deep" ? path.join(dir, "one", "two", "three") : path.join(dir, "sub");
  const leaf = path.join(listed, "page.html");
  const keep = path.join(dir, "keep.txt");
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
  const watching = compiler.watch({ aggregateTimeout: 30, followSymlinks: false }, (err, stats) => {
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
    if (scenario !== "quiet" && scenario !== "delete-only") fs.writeFileSync(keep, "updated");
    await delay(300);
    allowRead();
    await read;
    await delay(120);
    if (scenario !== "quiet") fs.unlinkSync(leaf);
    release();
    if (expected === "observe" || scenario === "quiet") {
      await until(() => builds.length > 0);
      await delay(2000);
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
    console.log(JSON.stringify({ engine, scenario, second, beforeControl, control: builds.at(-1) }));
    if (scenario === "quiet") assert.deepEqual(beforeControl, ["page.html"]);
    else if (expected !== "observe") assert.equal(beforeControl[1], expected);
  } finally {
    allowRead(); release();
    await new Promise(resolve => watching.close(resolve));
    await new Promise(resolve => compiler.close(resolve));
    fs.rmSync(project, {recursive:true});
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
