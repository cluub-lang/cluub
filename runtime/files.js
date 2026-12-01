// Where uploaded files are kept. Node only. Each storage has put(id, bytes, meta), get(id) and remove(id);
// meta is {name, type, size}. The default is the project's storage/uploads folder; set S3_BUCKET (and
// S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION, and S3_ENDPOINT for R2, MinIO and others) for S3.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createFileStorage(env, root, fetchImpl = globalThis.fetch) {
  if (env.S3_BUCKET) return s3Files(env, fetchImpl);
  return diskFiles(path.resolve(root, env.CLUUB_UPLOADS || 'storage/uploads'));
}

export function diskFiles(dir) {
  const file = (id) => path.join(dir, id);
  return {
    where: dir,
    async put(id, bytes, meta) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file(id), bytes);
      fs.writeFileSync(`${file(id)}.json`, JSON.stringify(meta));
    },
    async get(id) {
      try { return { bytes: fs.readFileSync(file(id)), meta: JSON.parse(fs.readFileSync(`${file(id)}.json`, 'utf8')) }; }
      catch { return null; }
    },
    async remove(id) { fs.rmSync(file(id), { force: true }); fs.rmSync(`${file(id)}.json`, { force: true }); },
    async keep(id) {
      try {
        const meta = JSON.parse(fs.readFileSync(`${file(id)}.json`, 'utf8'));
        if (!meta.kept) fs.writeFileSync(`${file(id)}.json`, JSON.stringify({ ...meta, kept: true }));
      } catch { /* not stored here: nothing to keep */ }
    },
    // Deletes files uploaded before `before` (ms) that no saved item uses. Files from before this rule
    // (without an upload time) are never deleted.
    async sweep(before) {
      let n = 0;
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^[A-Za-z0-9_-]{32}\.json$/.test(x)) : []) {
        let meta;
        try { meta = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
        if (meta.uploaded && !meta.kept && meta.uploaded < before) { await this.remove(f.slice(0, 32)); n++; }
      }
      return n;
    },
  };
}

// ---------- S3 (AWS Signature Version 4) ----------
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// Signs a request; returns the headers to send. Exported for tests (AWS's published example).
export function signV4({ method, url, headers = {}, body = '', accessKey, secretKey, region, service = 's3', date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const all = { ...headers, host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const query = [...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [method, u.pathname.split('/').map((p) => enc(decodeURIComponent(p))).join('/'), query,
    names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

export function s3Files(env, fetchImpl = globalThis.fetch) {
  const region = env.S3_REGION || 'us-east-1';
  const bucket = env.S3_BUCKET;
  const base = (env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`).replace(/\/+$/, '');
  const prefix = (env.S3_PREFIX || 'uploads/').replace(/^\/+/, '');
  const accessKey = env.S3_ACCESS_KEY_ID, secretKey = env.S3_SECRET_ACCESS_KEY;
  if (!accessKey || !secretKey) throw new Error('S3_BUCKET is set, so uploads go to S3: also set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (and S3_ENDPOINT for R2, MinIO and other S3-compatible storage).');
  // Path-style addresses (endpoint/bucket/key) work with AWS and the S3-compatible services.
  const url = (key) => `${base}/${enc(bucket)}/${key.split('/').map(enc).join('/')}`;
  const call = async (method, key, body = '', headers = {}) => {
    const signed = signV4({ method, url: url(key), headers, body, accessKey, secretKey, region });
    let res;
    try { res = await fetchImpl(url(key), { method, headers: signed, body: method === 'PUT' ? body : undefined }); }
    catch (e) { throw Object.assign(new Error(`Could not reach the file storage: ${e.message}`), { status: 502, code: 'network' }); }
    return res;
  };
  const callList = async (token) => {
    const u = `${base}/${enc(bucket)}?list-type=2&prefix=${enc(prefix)}${token ? `&continuation-token=${enc(token)}` : ''}`;
    const signed = signV4({ method: 'GET', url: u, accessKey, secretKey, region });
    let res;
    try { res = await fetchImpl(u, { method: 'GET', headers: signed }); }
    catch (e) { throw Object.assign(new Error(`Could not reach the file storage: ${e.message}`), { status: 502, code: 'network' }); }
    if (!res.ok) await fail(res, 'list the files');
    const xml = await res.text();
    const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    return { keys: [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => unxml(m[1])), next: /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([^<]*)</.exec(xml)?.[1] || '') || null : null };
  };
  const fail = async (res, what) => { const t = await res.text().catch(() => ''); throw Object.assign(new Error(`The file storage refused to ${what} (${res.status}): ${(/<Message>([^<]*)/.exec(t)?.[1]) || t.slice(0, 120)}`), { status: 502, code: 'network' }); };
  return {
    where: `s3://${bucket}/${prefix}`,
    async put(id, bytes, meta) {
      const r1 = await call('PUT', prefix + id, Buffer.from(bytes), { 'content-type': meta.type });
      if (!r1.ok) await fail(r1, 'save the file');
      const r2 = await call('PUT', `${prefix}${id}.json`, JSON.stringify(meta), { 'content-type': 'application/json' });
      if (!r2.ok) await fail(r2, 'save the file details');
    },
    async get(id) {
      const m = await call('GET', `${prefix}${id}.json`);
      if (m.status === 404 || m.status === 403) return null;
      if (!m.ok) await fail(m, 'read the file details');
      const meta = await m.json();
      const f = await call('GET', prefix + id);
      if (!f.ok) return null;
      return { bytes: Buffer.from(await f.arrayBuffer()), meta };
    },
    async remove(id) { await call('DELETE', prefix + id); await call('DELETE', `${prefix}${id}.json`); },
    async keep(id) {
      const m = await call('GET', `${prefix}${id}.json`);
      if (!m.ok) return;
      const meta = await m.json();
      if (meta.kept) return;
      const r = await call('PUT', `${prefix}${id}.json`, JSON.stringify({ ...meta, kept: true }), { 'content-type': 'application/json' });
      if (!r.ok) await fail(r, 'save the file details');
    },
    async sweep(before) {
      let n = 0, token = null;
      do {
        // ListObjectsV2, one page (up to 1000 keys) at a time.
        const list = await callList(token);
        for (const key of list.keys.filter((k) => k.endsWith('.json'))) {
          const id = key.slice(prefix.length, -5);
          if (!/^[A-Za-z0-9_-]{32}$/.test(id)) continue;
          const m = await call('GET', key);
          if (!m.ok) continue;
          const meta = await m.json().catch(() => ({}));
          if (meta.uploaded && !meta.kept && meta.uploaded < before) { await this.remove(id); n++; }
        }
        token = list.next;
      } while (token);
      return n;
    },
  };
}
