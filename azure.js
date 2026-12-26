const https = require('https');

// Azure Blob Storage through the REST APIs, signed in with Microsoft Entra ID. No SDK is used, so the
// extension keeps working on the Node version that ships with the oldest supported VS Code.
// Callers supply the access tokens:
//   - management (ARM) tokens to find the storage accounts
//   - storage tokens to list and create containers and to upload (needs the "Storage Blob Data Contributor" role)

const API_VERSION = '2021-08-06';
const ARM = 'https://management.azure.com';
const ARM_SCOPE = `${ARM}/.default`;
const STORAGE_SCOPE = 'https://storage.azure.com/.default';

// One HTTPS request. Resolves { status, body }; rejects on network errors.
function send(url, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { method, hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search, headers },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.setTimeout(30000, () => req.destroy(new Error('Azure took too long to reply.')));
    req.on('error', reject);
    req.end(body);
  });
}

/* ------------------------- Management (accounts) ------------------------ */

// Reads every page of an ARM list.
async function armList(pathAndQuery, token) {
  const items = [];
  let next = ARM + pathAndQuery;
  while (next) {
    const url = new URL(next);
    if (url.origin !== ARM) throw new Error('Azure returned an unexpected next-page address.'); // never send the token elsewhere
    const res = await send(url, 'GET', { authorization: `Bearer ${token}` });
    let json;
    try {
      json = JSON.parse(res.body);
    } catch {
      throw new Error(`Azure returned HTTP ${res.status}.`);
    }
    if (res.status !== 200) throw new Error((json.error && json.error.message) || `Azure returned HTTP ${res.status}.`);
    items.push(...(json.value || []));
    next = json.nextLink;
  }
  return items;
}

const listTenants = async (token) => (await armList('/tenants?api-version=2020-01-01', token)).map((t) => t.tenantId);

// Storage accounts in every subscription of one tenant: [{ name, url, subscription }].
async function listStorageAccounts(token) {
  const out = [];
  const subs = await armList('/subscriptions?api-version=2020-01-01', token);
  for (const s of subs) {
    const accounts = await armList(`/subscriptions/${encodeURIComponent(s.subscriptionId)}/providers/Microsoft.Storage/storageAccounts?api-version=2023-01-01`, token);
    for (const a of accounts) {
      const blob = a.properties && a.properties.primaryEndpoints && a.properties.primaryEndpoints.blob;
      if (blob) out.push({ name: a.name, url: blob.replace(/\/+$/, ''), subscription: s.displayName || s.subscriptionId });
    }
  }
  return out;
}

/* ------------------------------ Blob data ------------------------------- */

// { endpoint, getToken } for the blob calls below. Throws a plain message when no account is chosen.
function resolveTarget({ accountUrl, getToken }) {
  let u;
  try {
    u = new URL(String(accountUrl || '').trim());
  } catch {
    throw new Error('Sign in and choose a storage account in Settings.');
  }
  if (u.protocol !== 'https:') throw new Error('The storage account URL must start with https://');
  return { endpoint: u.origin + u.pathname.replace(/\/+$/, ''), getToken };
}

function errorFromResponse(status, body) {
  const code = (/<Code>([^<]+)<\/Code>/.exec(body) || [])[1] || '';
  const msg = (/<Message>([\s\S]*?)<\/Message>/.exec(body) || [])[1] || '';
  const first = msg.split(/\r?\n/)[0].trim();
  const err = new Error(
    code === 'AuthorizationPermissionMismatch'
      ? 'Your account needs the "Storage Blob Data Contributor" role on this storage account (a new role can take a few minutes to apply).'
      : `Azure returned HTTP ${status}${code ? ` (${code})` : ''}${first ? `: ${first}` : ''}`
  );
  err.statusCode = status;
  err.code = code;
  return err;
}

async function request(target, method, pathAndQuery, extraHeaders, payload) {
  const url = new URL(target.endpoint + pathAndQuery);
  const body = payload === undefined ? Buffer.alloc(0) : Buffer.from(payload, 'utf8');
  const headers = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
    ...extraHeaders,
    'content-length': String(body.length),
    authorization: `Bearer ${await target.getToken()}`
  };
  return send(url, method, headers, body);
}

// Container names in the account, sorted.
async function listContainers(target) {
  const names = [];
  let marker = '';
  do {
    const res = await request(target, 'GET', `/?comp=list${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`, {});
    if (res.status !== 200) throw errorFromResponse(res.status, res.body);
    for (const m of res.body.matchAll(/<Container>\s*<Name>([^<]+)<\/Name>/g)) names.push(m[1]);
    marker = (/<NextMarker>([^<]+)<\/NextMarker>/.exec(res.body) || [])[1] || '';
  } while (marker);
  return names.filter((n) => !n.startsWith('$')).sort(); // $web, $logs etc. are system containers
}

// Creates a private container. Resolves 'created' or 'exists'.
async function createContainer(target, name) {
  const res = await request(target, 'PUT', `/${encodeURIComponent(name)}?restype=container`, {});
  if (res.status === 201) return 'created';
  const err = errorFromResponse(res.status, res.body);
  if (err.code === 'ContainerAlreadyExists') return 'exists';
  throw err;
}

// Uploads `content` as the blob `name` in `container`. A "/" in the name makes a folder. Resolves 'uploaded', or 'exists' when the blob is
// already there and overwrite is off (nothing is changed). Throws on any other failure.
async function uploadBlob({ target, container, name, content, overwrite, contentType = 'text/markdown; charset=utf-8' }) {
  const headers = { 'x-ms-blob-type': 'BlockBlob', 'content-type': contentType };
  if (!overwrite) headers['if-none-match'] = '*';
  const res = await request(target, 'PUT', `/${encodeURIComponent(container)}/${name.split('/').map(encodeURIComponent).join('/')}`, headers, content);
  if (res.status === 201) return 'uploaded';
  const err = errorFromResponse(res.status, res.body);
  if (!overwrite && (err.code === 'BlobAlreadyExists' || err.code === 'ConditionNotMet' || res.status === 412)) return 'exists';
  throw err;
}

// Container names: 3-63 characters, lower-case letters, digits and single hyphens, starting and ending with a letter or digit.
const validContainerName = (n) => /^[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]$/.test(String(n || ''));

module.exports = {
  ARM_SCOPE, STORAGE_SCOPE, listTenants, listStorageAccounts, resolveTarget, listContainers, createContainer,
  uploadBlob, validContainerName
};
