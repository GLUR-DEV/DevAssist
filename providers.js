const https = require('https');
const gemini = require('./gemini');
const claudeCode = require('./claudecode');

// Providers offered in Settings. Claude Code runs the local CLI (no API key); Gemini has its own API;
// everything else speaks the OpenAI chat-completions API.
// Default model names change over time; users can override them per provider.
const PROVIDERS = [
  { id: 'gemini', label: 'Google Gemini', type: 'gemini', defaultModel: 'gemini-3.5-flash-lite' },
  { id: 'claude-code', label: 'Claude Code (your subscription)', type: 'claude-code', defaultModel: 'haiku' },
  { id: 'openrouter', label: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'qwen/qwen3-coder:free' },
  { id: 'groq', label: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'llama-3.3-70b-versatile' },
  { id: 'mistral', label: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1', defaultModel: 'codestral-latest' },
  { id: 'github', label: 'GitHub Models', type: 'openai', baseUrl: 'https://models.github.ai/inference', defaultModel: 'openai/gpt-4o-mini' },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', type: 'openai', baseUrl: '', defaultModel: '' }
];

function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
}

// POST {baseUrl}/chat/completions and return the reply text.
function openaiChat({ baseUrl, apiKey, model, prompt, token, temperature }) {
  let url;
  try {
    url = new URL(baseUrl.replace(/\/+$/, '') + '/chat/completions');
  } catch {
    return Promise.reject(new Error(`Invalid base URL: "${baseUrl}"`));
  }
  if (url.protocol !== 'https:') return Promise.reject(new Error('The base URL must start with https://'));
  const payload = { model, messages: [{ role: 'user', content: prompt }] };
  if (typeof temperature === 'number') payload.temperature = temperature;
  const body = JSON.stringify(payload);
  const options = {
    method: 'POST',
    hostname: url.hostname,
    port: url.port || 443,
    path: url.pathname + url.search,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      Authorization: `Bearer ${apiKey}`,
      'X-Title': 'DevAssist'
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
        if (res.statusCode < 200 || res.statusCode >= 300 || json.error) {
          const e = json.error;
          return reject(new Error((e && (e.message || e)) || `HTTP ${res.statusCode}`));
        }
        const msg = json.choices && json.choices[0] && json.choices[0].message;
        const content = msg && msg.content;
        const text = Array.isArray(content) ? content.map((p) => p.text || '').join('') : content || '';
        if (!text) return reject(new Error('The model returned no text.'));
        resolve(text);
      });
    });
    req.on('error', reject);
    if (token) token.onCancellationRequested(() => req.destroy(new Error('Cancelled.')));
    req.write(body);
    req.end();
  });
}

function generate({ provider, baseUrl, apiKey, model, prompt, token, temperature, claudePath, images, timeout }) {
  const p = getProvider(provider);
  if (p.type === 'claude-code') return claudeCode.generate({ claudePath, model, prompt, token, images, timeout }); // the only one that can be sent pictures
  if (p.type === 'gemini') return gemini.generate({ apiKey, model, prompt, token, temperature });
  const url = p.id === 'custom' ? baseUrl : p.baseUrl;
  if (!url) return Promise.reject(new Error('Set a base URL for the custom provider in Settings.'));
  return openaiChat({ baseUrl: url, apiKey, model, prompt, token, temperature });
}

module.exports = { PROVIDERS, getProvider, generate };
