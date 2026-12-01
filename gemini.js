const https = require('https');

// Calls the Gemini generateContent REST API and returns the response as raw text.
// Uses Node's https module (VS Code 1.80 runs on a Node version without global fetch).
function generate({ apiKey, model, prompt, token, temperature }) {
  const payload = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
  if (typeof temperature === 'number') payload.generationConfig = { temperature };
  const body = JSON.stringify(payload);
  const options = {
    hostname: 'generativelanguage.googleapis.com',
    path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'x-goog-api-key': apiKey
    }
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(data);
        } catch {
          return reject(new Error(`Unexpected response (HTTP ${res.statusCode}).`));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error((json.error && json.error.message) || `HTTP ${res.statusCode}`));
        }
        const cand = json.candidates && json.candidates[0];
        const text = cand && cand.content && Array.isArray(cand.content.parts)
          ? cand.content.parts.map((p) => p.text || '').join('')
          : '';
        if (!text) {
          const reason = (json.promptFeedback && json.promptFeedback.blockReason) || (cand && cand.finishReason) || 'empty response';
          return reject(new Error(`The model returned no text (${reason}).`));
        }
        resolve(text);
      });
    });
    req.on('error', reject);
    if (token) token.onCancellationRequested(() => req.destroy(new Error('Cancelled.')));
    req.write(body);
    req.end();
  });
}

module.exports = { generate };
