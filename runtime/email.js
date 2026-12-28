// Sending email for `send email to ..., subject ..., text ...`. Node only (SMTP needs node:net / node:tls).
// The provider comes from CLUUB_EMAIL, or from whichever key is set:
//   RESEND_API_KEY -> resend, POSTMARK_TOKEN -> postmark, SMTP_URL -> smtp (smtp://user:pass@host:587, smtps:// for 465)
// With none in development, emails are printed to the server log instead of sent.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

export function emailProvider(env) {
  const p = String(env.CLUUB_EMAIL || '').toLowerCase();
  if (p) return p;
  if (env.RESEND_API_KEY) return 'resend';
  if (env.POSTMARK_TOKEN) return 'postmark';
  if (env.SMTP_URL) return 'smtp';
  return null;
}

const notSetUp = (why) => Object.assign(new Error(`Email isn't set up: ${why}`), { status: 503, code: 'email_setup' });

export function createMailer(env, { dev = false, fetchImpl = globalThis.fetch, log = console.log } = {}) {
  const provider = emailProvider(env) || (dev ? 'log' : null);
  const from = env.EMAIL_FROM;
  return async (m) => {
    if (!provider) throw notSetUp('set RESEND_API_KEY, POSTMARK_TOKEN or SMTP_URL, and EMAIL_FROM, in the environment.');
    if (provider === 'log') {
      log(`\n✉  Email (not sent: no email provider is set up)\n   To: ${m.to}\n   Subject: ${m.subject}\n\n${m.text.split('\n').map((l) => `   ${l}`).join('\n')}\n`);
      return;
    }
    if (!from) throw notSetUp('set EMAIL_FROM to the sender address, for example "Shop <hello@shop.example.com>".');
    if (provider === 'resend') return httpSend(fetchImpl, 'https://api.resend.com/emails', { authorization: `Bearer ${env.RESEND_API_KEY || ''}` }, { from, to: [m.to], subject: m.subject, text: m.text }, 'Resend');
    if (provider === 'postmark') return httpSend(fetchImpl, 'https://api.postmarkapp.com/email', { 'x-postmark-server-token': env.POSTMARK_TOKEN || '' }, { From: from, To: m.to, Subject: m.subject, TextBody: m.text, MessageStream: 'outbound' }, 'Postmark');
    if (provider === 'smtp') {
      if (!env.SMTP_URL) throw notSetUp('set SMTP_URL, for example smtp://user:password@smtp.example.com:587.');
      return smtpSend(env.SMTP_URL, from, m);
    }
    throw notSetUp(`unknown provider "${provider}" in CLUUB_EMAIL. Use resend, postmark or smtp.`);
  };
}

async function httpSend(fetchImpl, url, headers, body, name) {
  let res;
  try { res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body) }); }
  catch (e) { throw Object.assign(new Error(`Could not reach ${name}: ${e.message}`), { status: 502, code: 'email' }); }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text.slice(0, 200);
    try { const j = JSON.parse(text); detail = j.message || j.Message || detail; } catch { /* plain text */ }
    throw Object.assign(new Error(`${name} refused the email (${res.status}): ${detail}`), { status: 502, code: 'email' });
  }
}

// ---------- SMTP (RFC 5321) with STARTTLS and AUTH PLAIN / LOGIN ----------
const bareAddress = (s) => (/<([^>]+)>/.exec(s)?.[1] || s).trim();
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
// A name with a comma, a dot or other special characters stays in quotes: `"Shop, Inc." <hello@shop.example.com>`.
const encodeName = (s) => (/^[\w !#$%&'*+/=?^`{|}~-]*$/.test(s) || !/^[\x20-\x7e]*$/.test(s) ? encodeHeader(s) : `"${s.replace(/["\\]/g, '\\$&')}"`);
const encodeFrom = (s) => {
  const m = /^(.*)<([^>]+)>\s*$/.exec(s), name = m?.[1].trim();
  if (!name) return s;
  const quoted = /^"(.*)"$/.exec(name);
  return `${encodeName(quoted ? quoted[1].replace(/\\(.)/g, '$1') : name)} <${m[2]}>`;
};

export function buildMessage(from, m, date = new Date()) {
  const body = Buffer.from(m.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const domain = bareAddress(from).split('@')[1] || 'localhost';
  return [
    `From: ${encodeFrom(from)}`, `To: ${m.to}`, `Subject: ${encodeHeader(m.subject)}`, `Date: ${date.toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64',
    '', body,
  ].join('\r\n');
}

export async function smtpSend(smtpUrl, from, m) {
  const u = new URL(smtpUrl);
  const secure = u.protocol === 'smtps:';
  const host = u.hostname, port = Number(u.port || (secure ? 465 : 587));
  const fail = (msg) => Object.assign(new Error(`SMTP ${host}: ${msg}`), { status: 502, code: 'email' });
  let sock = await new Promise((resolve, reject) => {
    const s = secure ? tls.connect({ host, port, servername: host }, () => resolve(s)) : net.connect(port, host, () => resolve(s));
    s.once('error', (e) => reject(fail(e.message)));
    s.setTimeout(30000, () => { s.destroy(); reject(fail('timed out')); });
  });
  let buf = '';
  let wake = null, broken = null;
  const rouse = () => { const w = wake; wake = null; w?.(); };
  // A connection that breaks, closes or stays silent for 30 seconds ends the wait for a reply too.
  const listen = (s) => {
    s.on('data', (d) => { buf += d.toString('utf8'); rouse(); });
    s.on('error', (e) => { broken ||= e.message; rouse(); });
    s.on('close', rouse);
    s.setTimeout(30000, () => { broken ||= 'timed out'; s.destroy(); });
  };
  listen(sock);
  // One reply: lines "250-..." continue, "250 ..." ends it.
  const reply = () => new Promise((resolve, reject) => {
    const tryRead = () => {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const text = lines.slice(0, i + 1).join('\n');
          buf = lines.slice(i + 1).join('\r\n');
          return resolve({ code: Number(lines[i].slice(0, 3)), text });
        }
      }
      if (sock.destroyed) return reject(fail(broken || 'the connection closed'));
      wake = tryRead;
    };
    tryRead();
  });
  const cmd = async (line, ok) => {
    if (line !== null) sock.write(`${line}\r\n`);
    const r = await reply();
    if (!ok.includes(r.code)) throw fail(`${line === null ? 'greeting' : line.split(' ')[0]} failed: ${r.text.split('\n').pop()}`);
    return r;
  };
  try {
    await cmd(null, [220]);
    let ehlo = await cmd('EHLO cluub', [250]);
    if (!secure && /STARTTLS/i.test(ehlo.text)) {
      await cmd('STARTTLS', [220]);
      sock.removeAllListeners('data');
      sock.setTimeout(0); // the encrypted connection has its own
      sock = await new Promise((resolve, reject) => {
        const t = tls.connect({ socket: sock, servername: host }, () => resolve(t));
        t.once('error', (e) => reject(fail(e.message)));
        t.once('close', () => reject(fail('the connection closed')));
        t.setTimeout(30000, () => { t.destroy(); reject(fail('timed out')); });
      });
      buf = ''; listen(sock);
      ehlo = await cmd('EHLO cluub', [250]);
    }
    if (u.username) {
      const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
      if (!secure && !(sock instanceof tls.TLSSocket) && !['localhost', '127.0.0.1', '::1'].includes(host)) throw fail('the server offers no encryption (STARTTLS), so Cluub will not send the password. Use smtps:// or a server with STARTTLS.');
      if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo.text)) await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`, [235]);
      else { await cmd('AUTH LOGIN', [334]); await cmd(Buffer.from(user).toString('base64'), [334]); await cmd(Buffer.from(pass).toString('base64'), [235]); }
    }
    await cmd(`MAIL FROM:<${bareAddress(from)}>`, [250]);
    await cmd(`RCPT TO:<${bareAddress(m.to)}>`, [250, 251]);
    await cmd('DATA', [354]);
    await cmd(`${buildMessage(from, m)}\r\n.`, [250]);
    sock.write('QUIT\r\n');
  } finally { setTimeout(() => sock.destroy(), 100).unref?.(); }
}
