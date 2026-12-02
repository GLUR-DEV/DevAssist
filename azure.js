const https = require('https');
const http = require('http');
const crypto = require('crypto');

// Uploads a text file to an Azure Blob Storage container with the Blob REST API. No SDK is used, so the
// extension keeps working on the Node version that ships with the oldest supported VS Code.
// Two ways to authenticate:
//   - a connection string: account name + key (Shared Key), or a SAS connection string
//   - Microsoft Entra ID: a bearer token supplied by the caller (needs the "Storage Blob Data Contributor" role)

const API_VERSION = '2021-08-06';

// "Key=Value;Key=Value" -> { key: value } (keys lower-cased; values may contain "=", e.g. base64 keys).
function parseConnectionString(text) {
  const out = {};
  for (const part of String(text || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

// Turns the Azure settings into something uploadBlob can use. Throws an Error with a plain message when
// something needed is missing or malformed.
//   { kind: 'sharedKey', account, key, endpoint } | { kind: 'sas', endpoint, sas } | { kind: 'bearer', endpoint, getToken }
function resolveTarget({ auth, connectionString, accountUrl, getToken }) {
  if (auth === 'entra') {
    let u;
    try {
      u = new URL(String(accountUrl || '').trim());
    } catch {
      throw new Error('Set the storage account URL (for example https://myaccount.blob.core.windows.net) in Settings.');
    }
    if (u.protocol !== 'https:') throw new Error('The storage account URL must start with https://');
    return { kind: 'bearer', endpoint: u.origin + u.pathname.replace(/\/+$/, ''), getToken };
  }
  const cs = parseConnectionString(connectionString);
  if (!Object.keys(cs).length) throw new Error('Set the Azure connection string in Settings.');
  const protocol = (cs.defaultendpointsprotocol || 'https').toLowerCase();
  const suffix = cs.endpointsuffix || 'core.windows.net';
  const endpoint = (cs.blobendpoint || (cs.accountname ? `${protocol}://${cs.accountname}.blob.${suffix}` : '')).replace(/\/+$/, '');
  if (!endpoint) throw new Error('The Azure connection string has no AccountName or BlobEndpoint.');
  if (cs.sharedaccesssignature) return { kind: 'sas', endpoint, sas: cs.sharedaccesssignature.replace(/^\?/, '') };
  if (!cs.accountname || !cs.accountkey) throw new Error('The Azure connection string needs AccountName and AccountKey (or a SharedAccessSignature).');
  return { kind: 'sharedKey', account: cs.accountname, key: cs.accountkey, endpoint };
}

// Shared Key signature: https://learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key
function sharedKeyHeader(target, method, url, headers) {
  const h = (n) => headers[n] || '';
  const length = h('content-length');
  const canonHeaders = Object.keys(headers)
    .filter((k) => k.startsWith('x-ms-'))
    .sort()
    .map((k) => `${k}:${String(headers[k]).trim()}\n`)
    .join('');
  let canonResource = `/${target.account}${url.pathname}`;
  const params = {};
  for (const [k, v] of url.searchParams) (params[k.toLowerCase()] = params[k.toLowerCase()] || []).push(v);
  for (const k of Object.keys(params).sort()) canonResource += `\n${k}:${params[k].sort().join(',')}`;
  const toSign = [
    method, h('content-encoding'), h('content-language'), length === '0' ? '' : length, h('content-md5'),
    h('content-type'), '', h('if-modified-since'), h('if-match'), h('if-none-match'), h('if-unmodified-since'), h('range')
  ].join('\n') + '\n' + canonHeaders + canonResource;
  const sig = crypto.createHmac('sha256', Buffer.from(target.key, 'base64')).update(toSign, 'utf8').digest('base64');
  return `SharedKey ${target.account}:${sig}`;
}

function errorFromResponse(status, body) {
  const code = (/<Code>([^<]+)<\/Code>/.exec(body) || [])[1] || '';
  const msg = (/<Message>([\s\S]*?)<\/Message>/.exec(body) || [])[1] || '';
  const first = msg.split(/\r?\n/)[0].trim();
  const err = new Error(`Azure returned HTTP ${status}${code ? ` (${code})` : ''}${first ? `: ${first}` : ''}`);
  err.statusCode = status;
  err.code = code;
  return err;
}

// One signed request. Resolves { status, body }; rejects on network errors.
async function request(target, method, pathAndQuery, extraHeaders, payload) {
  const url = new URL(target.endpoint + pathAndQuery);
  const body = payload === undefined ? Buffer.alloc(0) : Buffer.from(payload, 'utf8');
  const headers = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
    ...extraHeaders,
    'content-length': String(body.length)
  };
  if (target.kind === 'sas') {
    for (const [k, v] of new URLSearchParams(target.sas)) url.searchParams.set(k, v);
  } else if (target.kind === 'bearer') {
    headers.authorization = `Bearer ${await target.getToken()}`;
  } else {
    headers.authorization = sharedKeyHeader(target, method, url, headers);
  }
  const lib = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      { method, hostname: url.hostname, port: url.port || (url.protocol === 'http:' ? 80 : 443), path: url.pathname + url.search, headers },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.setTimeout(30000, () => req.destroy(new Error('The upload to Azure timed out.')));
    req.on('error', reject);
    req.end(body);
  });
}

// Uploads `content` as the blob `name` in `container`. Resolves 'uploaded', or 'exists' when the blob is
// already there and overwrite is off (nothing is changed). Throws on any other failure.
async function uploadBlob({ target, container, name, content, overwrite }) {
  const headers = { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'text/markdown; charset=utf-8' };
  if (!overwrite) headers['if-none-match'] = '*';
  const res = await request(target, 'PUT', `/${encodeURIComponent(container)}/${encodeURIComponent(name)}`, headers, content);
  if (res.status === 201) return 'uploaded';
  const err = errorFromResponse(res.status, res.body);
  if (!overwrite && (err.code === 'BlobAlreadyExists' || err.code === 'ConditionNotMet' || res.status === 412)) return 'exists';
  throw err;
}

// Container names: 3-63 characters, lower-case letters, digits and single hyphens, starting and ending with a letter or digit.
const validContainerName = (n) => /^[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]$/.test(String(n || ''));

module.exports = { resolveTarget, uploadBlob, validContainerName, _request: request };
