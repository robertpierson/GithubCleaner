import { CLIENT_ID, SCOPE } from './config.js';
import { classify } from './lib/audit.js';
import { startSnake } from './snake.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

class AuthError extends Error {}

let activeScan = null; // { cancelled } while a scan runs
let game = null; // running Snake game, if any

// ---------- motion (skipped when the user prefers reduced motion) ----------

function animateIn(node) {
  if (reduceMotion.matches || !node.animate) return;
  node.animate(
    [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
    { duration: 360, easing: EASE_OUT },
  );
}

function fadeOut(node) {
  if (node.classList.contains('hidden')) return Promise.resolve();
  if (reduceMotion.matches || !node.animate) {
    node.classList.add('hidden');
    return Promise.resolve();
  }
  const anim = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out', fill: 'forwards' });
  return anim.finished.then(() => {
    anim.cancel();
    // A new scan may have started during the fade; leave the panel visible then.
    if (!activeScan) node.classList.add('hidden');
  });
}

function countUp(node, to) {
  if (reduceMotion.matches) {
    node.textContent = String(to);
    return;
  }
  const start = performance.now();
  const duration = 520;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    node.textContent = String(Math.round(to * eased));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- views ----------

function show(view) {
  for (const [name, id] of [['connect', 'view-connect'], ['scan', 'view-scan']]) {
    const node = $(id);
    const wasHidden = node.classList.contains('hidden');
    node.classList.toggle('hidden', view !== name);
    if (view === name && wasHidden) animateIn(node);
  }
  $('disconnect').classList.toggle('hidden', view !== 'scan');
}

function showError(message) {
  const el = $('error');
  el.textContent = message;
  el.classList.toggle('hidden', !message);
  if (message) animateIn(el);
}

// ---------- token storage (the user never sees it) ----------

async function getToken() {
  const { token } = await chrome.storage.local.get('token');
  return token || null;
}

async function clearToken() {
  await chrome.storage.local.remove('token');
}

// ---------- connect: GitHub device flow ----------
// The user only types a short code on github.com. No token is ever shown or pasted.

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  return res.json();
}

async function connect() {
  showError('');
  $('connect').disabled = true;
  try {
    const dev = await postForm('https://github.com/login/device/code', {
      client_id: CLIENT_ID,
      scope: SCOPE,
    });
    if (dev.error) throw new Error(dev.error_description || dev.error);

    $('user-code').textContent = dev.user_code;
    $('open-github').href = dev.verification_uri;
    $('device').classList.remove('hidden');
    animateIn($('device'));
    $('waiting').textContent = 'Waiting for approval…';

    let intervalMs = (dev.interval || 5) * 1000;
    const deadline = Date.now() + dev.expires_in * 1000;
    while (Date.now() < deadline) {
      await sleep(intervalMs);
      const r = await postForm('https://github.com/login/oauth/access_token', {
        client_id: CLIENT_ID,
        device_code: dev.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (r.access_token) {
        await chrome.storage.local.set({ token: r.access_token });
        $('device').classList.add('hidden');
        show('scan');
        scan();
        return;
      }
      if (r.error === 'slow_down') intervalMs += 5000;
      else if (r.error !== 'authorization_pending') throw new Error(r.error_description || r.error);
    }
    throw new Error('The code expired. Click Connect again.');
  } catch (err) {
    $('device').classList.add('hidden');
    showError(err.message);
  } finally {
    $('connect').disabled = false;
  }
}

async function copyCode() {
  const btn = $('copy-code');
  try {
    await navigator.clipboard.writeText($('user-code').textContent);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Select the code';
  }
  setTimeout(() => (btn.textContent = 'Copy'), 1600);
}

// ---------- GitHub API ----------

async function api(path, token) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (res.status === 401) throw new AuthError('GitHub connection expired.');
  if (!res.ok) {
    const err = new Error(`GitHub returned ${res.status} for ${path}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function listOwnedRepos(token) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api(`/user/repos?affiliation=owner&per_page=100&page=${page}`, token);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

// Runs fn over items with at most `limit` requests in flight.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function loadRepos(token, run, onProgress) {
  const list = await listOwnedRepos(token);
  let done = 0;
  const repos = await mapLimit(list, 8, async (r) => {
    if (run.cancelled) return null;
    let treeSha = null;
    try {
      const branch = await api(`/repos/${r.full_name}/branches/${encodeURIComponent(r.default_branch)}`, token);
      treeSha = branch.commit.commit.tree.sha;
    } catch (err) {
      // An empty repo has no branch yet, so GitHub answers 404.
      if (err.status !== 404) throw err;
    }
    onProgress(++done, list.length, r.name);
    return {
      name: r.name,
      fullName: r.full_name,
      archived: r.archived,
      fork: r.fork,
      size: r.size,
      stars: r.stargazers_count,
      pushedAt: Date.parse(r.pushed_at),
      treeSha,
      url: r.html_url,
    };
  });
  return repos.filter(Boolean);
}

// ---------- render ----------

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(label, href, className, description) {
  const a = el('a', className, label);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  if (description) a.setAttribute('aria-label', `${label}: ${description}`);
  return a;
}

function statBox(value, label, accent = false) {
  const box = el('div', `stat${accent ? ' accent' : ''}`);
  const number = el('b', '', '0');
  box.append(number, el('span', '', label));
  countUp(number, value);
  return box;
}

function renderItem(result, repo, index) {
  const li = el('li', `card${result.suggest ? ' suggest' : ''}`);
  li.style.setProperty('--i', String(index));

  const main = el('div', 'card-main');
  main.append(el('div', 'card-name', repo.name));
  const pushed = Number.isFinite(repo.pushedAt) ? `Last pushed ${dateFormat.format(repo.pushedAt)}` : 'Never pushed';
  main.append(el('div', 'card-meta', pushed));
  const chips = el('div', 'chips');
  for (const reason of result.reasons) chips.append(el('span', 'chip', reason));
  main.append(chips);

  // The extension never deletes. Deleting happens on GitHub, by the user.
  const actions = el('div', 'card-actions');
  actions.append(
    link('Open', repo.url, 'btn small', repo.name),
    link('Delete on GitHub', `${repo.url}/settings#danger-zone`, 'btn small danger', repo.name),
  );

  li.append(main, actions);
  return li;
}

function renderResults(results, repos) {
  const byName = new Map(repos.map((r) => [r.name, r]));
  const suggested = results.filter((r) => r.suggest);
  const review = results.filter((r) => !r.suggest);

  $('summary').replaceChildren(
    statBox(repos.length, 'Repos scanned'),
    statBox(suggested.length, 'Suggested', suggested.length > 0),
    statBox(review.length, 'Worth a look'),
  );
  $('summary').classList.remove('hidden');

  $('suggest-list').replaceChildren(...suggested.map((r, i) => renderItem(r, byName.get(r.name), i)));
  $('review-list').replaceChildren(...review.map((r, i) => renderItem(r, byName.get(r.name), suggested.length + i)));
  $('suggest-section').classList.toggle('hidden', suggested.length === 0);
  $('review-section').classList.toggle('hidden', review.length === 0);
  $('clean').classList.toggle('hidden', results.length > 0);
  if (results.length === 0) animateIn($('clean'));

  if (suggested.length > 0) {
    $('status').textContent = `${count(suggested.length, 'repo')} to consider. Check each one on GitHub before you delete.`;
  } else if (review.length > 0) {
    $('status').textContent = `Nothing certain. ${count(review.length, 'repo')} worth a look.`;
  } else {
    $('status').textContent = 'All clear.';
  }
}

// ---------- scan ----------

function setScanning(on) {
  $('scan').disabled = on;
  $('scan').textContent = on ? 'Scanning…' : 'Scan again';
  $('view-scan').setAttribute('aria-busy', String(on));
  $('stop').classList.toggle('hidden', !on);
  if (on) {
    $('progress').classList.remove('hidden');
    for (const id of ['summary', 'suggest-section', 'review-section', 'clean']) $(id).classList.add('hidden');
    $('live').replaceChildren();
    $('bar').classList.add('indeterminate');
    $('fill').style.width = '0%';
    animateIn($('progress'));
  }
}

function setProgress(done, total) {
  const percent = Math.round((done / total) * 100);
  $('bar').classList.remove('indeterminate');
  $('bar').setAttribute('aria-valuenow', String(percent));
  $('fill').style.width = `${percent}%`;
}

function addChecked(name) {
  const list = $('live');
  list.prepend(el('li', '', name));
  while (list.children.length > 60) list.lastElementChild.remove();
}

function startGame() {
  stopGame();
  game = startSnake($('snake'), (score) => {
    $('snake-score').textContent = String(score);
  });
}

function stopGame() {
  if (game) {
    game.stop();
    game = null;
  }
}

async function scan() {
  showError('');
  const token = await getToken();
  if (!token) return show('connect');
  if (activeScan) return;

  const run = { cancelled: false };
  activeScan = run;
  setScanning(true);
  startGame();
  $('status').textContent = 'Listing your repos…';

  try {
    const repos = await loadRepos(token, run, (done, total, name) => {
      setProgress(done, total);
      $('status').textContent = `Checked ${done} of ${total}…`;
      addChecked(name);
    });
    if (run.cancelled) {
      $('status').textContent = 'Scan stopped. Scan again to see results.';
    } else {
      renderResults(classify(repos), repos);
    }
  } catch (err) {
    if (err instanceof AuthError) {
      await clearToken();
      show('connect');
      showError('Your GitHub connection expired. Connect again.');
    } else {
      showError(`Scan failed: ${err.message}`);
      $('status').textContent = 'The scan did not finish.';
    }
  } finally {
    activeScan = null;
    stopGame();
    setScanning(false);
    fadeOut($('progress'));
  }
}

function stopScan() {
  if (!activeScan) return;
  activeScan.cancelled = true;
  $('status').textContent = 'Stopping…';
}

// ---------- wiring ----------

$('connect').addEventListener('click', connect);
$('copy-code').addEventListener('click', copyCode);
$('scan').addEventListener('click', scan);
$('stop').addEventListener('click', stopScan);
$('disconnect').addEventListener('click', async () => {
  if (activeScan) activeScan.cancelled = true;
  await clearToken();
  show('connect');
  showError('');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') stopScan();
});

(async () => {
  if (await getToken()) {
    show('scan');
    scan();
  } else {
    show('connect');
  }
})();
