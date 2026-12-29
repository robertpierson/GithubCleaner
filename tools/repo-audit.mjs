// Audit your own GitHub repos for copy-paste and abandoned ones.
// Read-only: prints suggestions, never deletes anything.
// Usage: node tools/repo-audit.mjs [--stale-days 180]
//        node tools/repo-audit.mjs --selftest
// Needs the gh CLI, logged in (gh auth login).

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { classify, nameStem } from '../extension/lib/audit.js';

const run = promisify(execFile);

async function gh(args) {
  const { stdout } = await run('gh', ['api', ...args], { maxBuffer: 50 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Owned repos plus the tree SHA of each default branch.
async function fetchRepos() {
  const list = await gh(['--paginate', 'user/repos?affiliation=owner&per_page=100']);
  const repos = [];
  for (const r of list) {
    let treeSha = null;
    try {
      const branch = await gh([`repos/${r.full_name}/branches/${r.default_branch}`]);
      treeSha = branch.commit.commit.tree.sha;
    } catch (err) {
      // An empty repo has no branch yet, so GitHub answers 404.
      if (!String(err.stderr).includes('HTTP 404')) throw err;
    }
    repos.push({
      name: r.name,
      fullName: r.full_name,
      archived: r.archived,
      fork: r.fork,
      size: r.size,
      stars: r.stargazers_count,
      pushedAt: Date.parse(r.pushed_at),
      treeSha,
    });
  }
  return repos;
}

function selfTest() {
  assert.equal(nameStem('qa'), 'qa');
  assert.equal(nameStem('qa-copy'), 'qa');
  assert.equal(nameStem('QA 2'), 'qa');
  assert.equal(nameStem('app (1)'), 'app');
  assert.equal(nameStem('app-v2'), 'app');
  assert.equal(nameStem('game1'), 'game1', 'digits need a separator to be stripped');

  const now = Date.parse('2026-12-29T00:00:00Z');
  const old = Date.parse('2026-01-01T00:00:00Z');
  const fresh = Date.parse('2026-12-01T00:00:00Z');
  const repo = (name, extra) => ({
    name, fullName: `me/${name}`, archived: false, fork: false,
    size: 5, stars: 0, pushedAt: fresh, treeSha: name, ...extra,
  });
  const repos = [
    repo('a', { treeSha: 'X' }),
    repo('b-copy', { treeSha: 'X', pushedAt: old }),
    repo('solo-old', { pushedAt: old }),
    repo('solo-old-starred', { pushedAt: old, stars: 3 }),
    repo('fresh-unique'),
    repo('arch', { archived: true, treeSha: 'X', pushedAt: old }),
    repo('qa', { treeSha: 'Q1', pushedAt: fresh }),
    repo('qa-old', { treeSha: 'Q2', pushedAt: old }),
    repo('lag', { size: 0, treeSha: 'L' }),
    repo('blank', { size: 5, treeSha: null }),
  ];
  const byName = Object.fromEntries(classify(repos, { now }).map((r) => [r.name, r]));
  assert.equal(byName['a'], undefined, 'keeper of identical group is not flagged');
  assert.deepEqual(byName['b-copy'].reasons, ['Same code as a', 'Untouched for 180+ days']);
  assert.equal(byName['b-copy'].suggest, true);
  assert.equal(byName['solo-old'].suggest, true, 'stale, no stars is suggested');
  assert.equal(byName['solo-old-starred'].suggest, false, 'starred stale repo is kept');
  assert.equal(byName['fresh-unique'], undefined);
  assert.equal(byName['arch'], undefined, 'archived repos are ignored');
  assert.deepEqual(byName['qa-old'].reasons, ['Older copy of qa', 'Untouched for 180+ days']);
  assert.equal(byName['qa-old'].suggest, true, 'old copy of a newer repo is suggested');
  assert.equal(byName['qa'], undefined, 'newer repo is kept');
  assert.equal(byName['lag'], undefined, 'size lag: repo with a branch is not empty');
  assert.deepEqual(byName['blank'].reasons, ['Empty repo'], 'no branch means empty');
  assert.equal(byName['blank'].suggest, true);
  console.log('selftest ok');
}

async function main() {
  const i = process.argv.indexOf('--stale-days');
  const staleDays = i > -1 ? Number(process.argv[i + 1]) : 180;
  const repos = await fetchRepos();
  const results = classify(repos, { staleDays });
  const suggested = results.filter((r) => r.suggest);
  console.log(`Scanned ${repos.length} repos. ${results.length} flagged, ${suggested.length} suggested for deletion.\n`);
  for (const r of results) {
    console.log(`${r.suggest ? 'SUGGEST' : 'review '}  ${r.name.padEnd(36)} ${r.reasons.join('; ')}`);
  }
  if (suggested.length) {
    console.log('\nTo delete one yourself (irreversible), run: gh repo delete <owner>/<name> --yes');
  }
}

if (process.argv.includes('--selftest')) {
  selfTest();
} else if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
