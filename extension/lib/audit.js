// Shared audit logic. Used by the browser extension and the CLI (tools/repo-audit.mjs).
// Pure functions only: no network, no DOM.

const DAY_MS = 24 * 60 * 60 * 1000;

// Words/numbers that people append to copies: "qa-copy", "qa 2", "qa (1)", "qa_old", "app-v2".
const COPY_SUFFIX = /(?:[-_ ]\d+|\(\d+\)|[-_ ]?(?:copy|old|backup|bak|final|new)|[-_ ]?v\d+)$/;

// "qa-copy" -> "qa". Returns the name itself when stripping would leave nothing.
export function nameStem(name) {
  let stem = name.toLowerCase();
  for (;;) {
    const next = stem.replace(COPY_SUFFIX, '').trim();
    if (next === stem || next === '') break;
    stem = next;
  }
  return stem;
}

// repos: [{ name, fullName, archived, fork, size, stars, pushedAt (ms), treeSha }]
// Returns one entry per flagged repo: { name, fullName, reasons[], suggest }.
export function classify(repos, { staleDays = 180, copyGapDays = 30, now = Date.now() } = {}) {
  const active = repos.filter((r) => !r.archived);

  // 1. Identical content (same git tree). Newest push is the keeper.
  const byTree = new Map();
  for (const r of active) {
    if (!r.treeSha) continue;
    if (!byTree.has(r.treeSha)) byTree.set(r.treeSha, []);
    byTree.get(r.treeSha).push(r);
  }
  const sameCodeOf = new Map();
  for (const group of byTree.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.pushedAt - a.pushedAt);
    for (const r of group.slice(1)) sameCodeOf.set(r.name, group[0].name);
  }

  // 2. Similar names ("qa" and "qa-copy"). Newest is the keeper; an older copy
  //    that has not been pushed for copyGapDays more than the keeper is suggested.
  const byStem = new Map();
  for (const r of active) {
    const stem = nameStem(r.name);
    if (!byStem.has(stem)) byStem.set(stem, []);
    byStem.get(stem).push(r);
  }
  const olderCopyOf = new Map();
  for (const group of byStem.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.pushedAt - a.pushedAt);
    const keeper = group[0];
    for (const r of group.slice(1)) {
      if (keeper.pushedAt - r.pushedAt >= copyGapDays * DAY_MS) olderCopyOf.set(r.name, keeper.name);
    }
  }

  const results = [];
  for (const r of active) {
    const reasons = [];
    const stale = now - r.pushedAt > staleDays * DAY_MS;
    if (sameCodeOf.has(r.name)) reasons.push(`Same code as ${sameCodeOf.get(r.name)}`);
    if (olderCopyOf.has(r.name)) reasons.push(`Older copy of ${olderCopyOf.get(r.name)}`);
    if (!r.treeSha) reasons.push('Empty repo');
    if (stale) reasons.push(`Untouched for ${staleDays}+ days`);
    if (r.fork) reasons.push('Forked from another project');
    if (reasons.length === 0) continue;
    const suggest =
      sameCodeOf.has(r.name) ||
      olderCopyOf.has(r.name) ||
      !r.treeSha ||
      (stale && r.stars === 0);
    results.push({ name: r.name, fullName: r.fullName, reasons, suggest });
  }
  return results.sort(
    (a, b) => Number(b.suggest) - Number(a.suggest) || a.name.localeCompare(b.name),
  );
}
