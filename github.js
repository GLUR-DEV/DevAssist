const https = require('https');

// One GitHub REST call. Resolves the parsed reply when the status is `expected`, else rejects with GitHub's message
// and `statusCode`.
function call(method, path, token, expected, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'DevAssist-VSCode',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const req = https.request({ method, hostname: 'api.github.com', path, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('error', reject);
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(data); } catch { /* keep {} */ }
        if (res.statusCode === expected) return resolve(json);
        const err = new Error(json.message || `HTTP ${res.statusCode}`);
        err.statusCode = res.statusCode;
        err.errors = Array.isArray(json.errors) ? json.errors : [];
        reject(err);
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('GitHub took too long to reply.')));
    req.on('error', reject);
    req.end(body);
  });
}

// Creates a published GitHub release. Returns the release's html_url.
// `latest`: true or false sets whether it gets the "Latest" badge; left out, GitHub decides.
async function createRelease({ token, repo, tag, name, body, latest }) {
  const payload = { tag_name: tag, name, body, draft: false, prerelease: false };
  if (latest !== undefined) payload.make_latest = String(latest); // GitHub wants a string
  try {
    return (await call('POST', `/repos/${repo}/releases`, token, 201, payload)).html_url || '';
  } catch (err) {
    if (err.statusCode === 422 && err.errors.some((e) => e.code === 'already_exists')) err.message = `a release for ${tag} already exists`;
    throw err;
  }
}

// Every release: [{ id, tag, draft }]. Drafts are only included when the account can write to the repository.
async function listReleases({ token, repo }) {
  const releases = [];
  for (let page = 1; ; page++) {
    const list = await call('GET', `/repos/${repo}/releases?per_page=100&page=${page}`, token, 200);
    if (!Array.isArray(list)) throw new Error('GitHub returned an unexpected list of releases.');
    releases.push(...list.map((r) => ({ id: r.id, tag: r.tag_name, draft: !!r.draft })));
    if (list.length < 100) return releases;
  }
}

// Replaces a release's notes. Nothing else is sent, so its title, date, files and "Latest" badge stay as they are.
async function updateReleaseNotes({ token, repo, id, body }) {
  await call('PATCH', `/repos/${repo}/releases/${id}`, token, 200, { body });
}

module.exports = { createRelease, listReleases, updateReleaseNotes };
