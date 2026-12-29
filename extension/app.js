import { CLIENT_ID, SCOPE } from './config.js';
import { classify } from './lib/audit.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class AuthError extends Error {}

// ---------- views ----------

function show(view) {
  $('view-connect').classList.toggle('hidden', view !== 'connect');
  $('view-scan').classList.toggle('hidden', view !== 'scan');
  $('disconnect').classList.toggle('hidden', view !== 'scan');
}

function showError(message) {
  const el = $('error');
  el.textContent = message;
  el.classList.toggle('hidden', !message);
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

async function loadRepos(token, onProgress) {
  const list = await listOwnedRepos(token);
  let done = 0;
  return mapLimit(list, 8, async (r) => {
    let treeSha = null;
    try {
      const branch = await api(`/repos/${r.full_name}/branches/${encodeURIComponent(r.default_branch)}`, token);
      treeSha = branch.commit.commit.tree.sha;
    } catch (err) {
      // An empty repo has no branch yet, so GitHub answers 404.
      if (err.status !== 404) throw err;
    }
    onProgress(++done, list.length);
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
}

// ---------- scan and render ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderItem(result, repoByName) {
  const repo = repoByName.get(result.name);
  const li = el('li', `item${result.suggest ? ' suggest' : ''}`);

  const main = el('div', 'item-main');
  main.append(el('div', 'item-name', result.fullName));
  const reasons = el('div', 'reasons');
  for (const reason of result.reasons) reasons.append(el('span', 'reason', reason));
  main.append(reasons);

  const actions = el('div', 'item-actions');
  const open = el('a', 'btn small', 'Open repo');
  open.href = repo.url;
  open.target = '_blank';
  open.rel = 'noopener';
  // Deleting is done on GitHub by the user. The extension never deletes.
  const remove = el('a', 'btn small', 'Delete on GitHub');
  remove.href = `${repo.url}/settings#danger-zone`;
  remove.target = '_blank';
  remove.rel = 'noopener';
  actions.append(open, remove);

  li.append(main, actions);
  return li;
}

function renderResults(results, repos) {
  const repoByName = new Map(repos.map((r) => [r.name, r]));
  const suggested = results.filter((r) => r.suggest);
  const review = results.filter((r) => !r.suggest);

  const summary = $('summary');
  summary.replaceChildren(
    statBox(repos.length, 'repos scanned'),
    statBox(suggested.length, 'suggested'),
    statBox(review.length, 'to review'),
  );
  summary.classList.remove('hidden');

  $('suggest-list').replaceChildren(...suggested.map((r) => renderItem(r, repoByName)));
  $('review-list').replaceChildren(...review.map((r) => renderItem(r, repoByName)));
  $('suggest-title').classList.toggle('hidden', suggested.length === 0);
  $('review-title').classList.toggle('hidden', review.length === 0);

  if (results.length === 0) {
    $('status').textContent = 'Nothing suspicious. Your repos look tidy.';
  } else {
    $('status').textContent = 'Review each suggestion before you delete anything on GitHub.';
  }
}

function statBox(value, label) {
  const box = el('div', 'stat');
  box.append(el('b', '', String(value)), el('span', '', label));
  return box;
}

async function scan() {
  showError('');
  const token = await getToken();
  if (!token) return show('connect');

  $('scan').disabled = true;
  $('status').textContent = 'Scanning…';
  try {
    const repos = await loadRepos(token, (done, total) => {
      $('status').textContent = `Scanning… ${done} of ${total}`;
    });
    renderResults(classify(repos), repos);
  } catch (err) {
    if (err instanceof AuthError) {
      await clearToken();
      show('connect');
      showError('Your GitHub connection expired. Connect again.');
    } else {
      showError(err.message);
      $('status').textContent = 'Scan failed.';
    }
  } finally {
    $('scan').disabled = false;
  }
}

// ---------- wiring ----------

$('connect').addEventListener('click', connect);
$('scan').addEventListener('click', scan);
$('disconnect').addEventListener('click', async () => {
  await clearToken();
  show('connect');
  showError('');
});

(async () => {
  show((await getToken()) ? 'scan' : 'connect');
})();
