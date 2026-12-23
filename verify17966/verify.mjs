import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

assert.equal(process.platform, 'win32');
const commits = ['8192bfbb6ff80599460a7b8fab261951f139fff9', '25f51e9bca4367310af6d1bc9dac44d74dac2546'];
console.log('Node', process.version);
for (const [i, sha] of commits.entries()) {
  const cwd = resolve(process.argv[i + 2]);
  const run = (cmd, args) => execFileSync(cmd, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    env: {...process.env, CARGO_PROFILE_TEST_DEBUG: '0'}
  }).trim();
  assert.equal(run('git', ['rev-parse', 'HEAD']), sha);
  console.log(sha, run('rustc', ['--version']));
  const path = resolve(cwd, 'crates/rspack_watcher_testing/tests/rename17966.rs');
  copyFileSync(new URL('./rename17966.rs', import.meta.url), path, constants.COPYFILE_EXCL);
  try {
    const log = run('cargo', ['test', '--locked', '-p', 'rspack_watcher_testing', '--test', 'rename17966', '--', '--nocapture']);
    console.log(log);
    assert.doesNotMatch(log, /watch error/);
    assert.match(log, i === 0 ? /rename while watching = Ok\(\(\)\)/ : /rename while watching = Err\(Os \{ code: 5, kind: PermissionDenied/);
    assert.match(log, /rename after close = ok/);
  } finally {
    unlinkSync(path);
  }
}
