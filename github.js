const https = require('https');

// Creates a published GitHub release. Returns the release's html_url.
function createRelease({ token, repo, tag, name, body }) {
  const payload = JSON.stringify({ tag_name: tag, name, body, draft: false, prerelease: false });
  const options = {
    method: 'POST',
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases`,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'DevAssist-VSCode',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  };
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(data); } catch { /* keep {} */ }
        if (res.statusCode === 201) return resolve(json.html_url || '');
        let msg = json.message || `HTTP ${res.statusCode}`;
        if (res.statusCode === 422 && Array.isArray(json.errors) && json.errors.some((e) => e.code === 'already_exists')) {
          msg = `a release for ${tag} already exists`;
        }
        reject(new Error(msg));
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

module.exports = { createRelease };
