// SAML 2.0 single sign-on, service provider side, for `oauth saml at "/saml"`. Node only (node:crypto, node:zlib).
//
// The visitor goes to the identity provider with an AuthnRequest (HTTP-Redirect binding) and comes back with a
// signed SAMLResponse (HTTP-POST binding). Everything in the response is checked before anyone is signed in:
// a strict XML parser (no DTDs or entities), Exclusive XML Canonicalization, the XML signature against the
// configured IdP certificate only (never one inside the message), and the identity is read only from the exact
// element whose signature was verified (no signature wrapping). Then Destination, Recipient, Audience, Issuer,
// validity times, InResponseTo against the cookie, the status, and replays.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { CluubRuntimeError } from './errors.js';

const NS = {
  xml: 'http://www.w3.org/XML/1998/namespace',
  xmlns: 'http://www.w3.org/2000/xmlns/',
  protocol: 'urn:oasis:names:tc:SAML:2.0:protocol',
  assertion: 'urn:oasis:names:tc:SAML:2.0:assertion',
  metadata: 'urn:oasis:names:tc:SAML:2.0:metadata',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
};
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SIGNATURE_METHODS = { 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256': 'sha256', 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512': 'sha512' };
const DIGEST_METHODS = { 'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256', 'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512' };
const SUCCESS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const EMAIL_FORMAT = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
export const SAML_SKEW_MS = 3 * 60000; // allowed clock difference with the identity provider
const MAX_XML = 256 * 1024;
const MAX_DEPTH = 64;
const MAX_ATTRS = 100, MAX_PREFIXES = 50; // on one element, in one PrefixList: far more than any provider sends

// A refused response: 400, and the message says what was wrong. It never contains the response itself, and the few
// values it quotes are cut short and kept to printable ASCII, so a hostile response can't forge log lines.
const refused = (why) => new CluubRuntimeError(`The SAML sign-in was refused: ${String(why).replace(/[^\x20-\x7e]/g, '?').slice(0, 400)}.`, 400, { code: 'saml' });
const setup = (msg) => new CluubRuntimeError(msg, 503, { code: 'oauth_setup' });

// ---------- a small, strict XML parser ----------
// Elements: { name, prefix, local, uri, attrs: [{ name, prefix, local, uri, value }], decls: [[prefix, uri]],
// scope (prefix → namespace, inherited), children, parent }. Text: { text }.
// No DOCTYPE, no entity declarations, no processing instructions, only the five predefined entities and
// character references. Comments are dropped (they are not signed: exclusive c14n without comments).
const NAME = /[A-Za-z_][A-Za-z0-9._-]*(?::[A-Za-z_][A-Za-z0-9._-]*)?/y;
const PREDEFINED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function parseXml(input) {
  if (typeof input !== 'string') throw refused('the response is not text');
  if (input.length > MAX_XML) throw refused('the response is too large');
  if (/<!DOCTYPE/i.test(input)) throw refused('it contains a DOCTYPE, which is never allowed');
  if (/<!ENTITY/i.test(input)) throw refused('it contains an ENTITY declaration, which is never allowed');
  const s = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); // XML line-end normalisation
  let i = 0;
  const bad = (why) => refused(`the response is not valid XML (${why})`);
  const ws = () => { while (i < s.length && ' \t\n'.includes(s[i])) i++; };
  const name = () => { NAME.lastIndex = i; const m = NAME.exec(s); if (!m) throw bad(`a name was expected at ${i}`); i = NAME.lastIndex; return m[0]; };
  const decode = (raw, attr) => raw.replace(/&([^;&<]*);|&|[\t\n]/g, (all, ref) => {
    if (all === '\t' || all === '\n') return attr ? ' ' : all; // attribute value normalisation
    if (ref === undefined) throw bad('a bare & character');
    if (PREDEFINED[ref]) return PREDEFINED[ref];
    const m = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(ref);
    if (!m) throw refused(`it uses the entity &${ref.slice(0, 20)}; which is not allowed`);
    const cp = m[1] ? parseInt(m[1], 16) : Number(m[2]);
    if (!(cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff))) throw bad('a character reference to an invalid character');
    return String.fromCodePoint(cp);
  });
  const misc = () => {
    for (;;) {
      ws();
      if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) throw bad('an unclosed comment'); i = e + 3; continue; }
      if (s.startsWith('<?', i)) throw bad('processing instructions are not allowed');
      return;
    }
  };
  const split = (qname) => { const c = qname.indexOf(':'); return c < 0 ? ['', qname] : [qname.slice(0, c), qname.slice(c + 1)]; };
  const root0 = Object.create(null); root0['p:xml'] = NS.xml;
  const element = (parent, scope, depth) => {
    if (depth > MAX_DEPTH) throw bad('it is nested too deeply');
    i++; // <
    const qname = name();
    const raw = [];
    for (;;) {
      const before = i; ws();
      if (s[i] === '>' || s.startsWith('/>', i)) break;
      if (i === before) throw bad(`a space was expected in <${qname}>`);
      const an = name(); ws();
      if (s[i] !== '=') throw bad(`attribute ${an} has no value`);
      i++; ws();
      const q = s[i];
      if (q !== '"' && q !== "'") throw bad(`attribute ${an} needs a quoted value`);
      const end = s.indexOf(q, i + 1);
      if (end < 0) throw bad('an unclosed attribute value');
      const rawValue = s.slice(i + 1, end);
      if (rawValue.includes('<')) throw bad('< inside an attribute value');
      i = end + 1;
      if (raw.length >= MAX_ATTRS) throw bad(`<${qname}> has more than ${MAX_ATTRS} attributes`);
      if (raw.some((a) => a.name === an)) throw bad(`attribute ${an} appears twice`);
      raw.push({ name: an, value: decode(rawValue, true) });
    }
    // Namespace declarations first, then resolve the element's and attributes' prefixes.
    const decls = [];
    for (const a of raw) {
      if (a.name === 'xmlns') decls.push(['', a.value]);
      else if (a.name.startsWith('xmlns:')) {
        const p = a.name.slice(6);
        if (!a.value) throw bad(`xmlns:${p} is empty`);
        if (p === 'xmlns' || (p === 'xml') !== (a.value === NS.xml) || a.value === NS.xmlns) throw bad(`a reserved namespace is redeclared (${p})`);
        decls.push([p, a.value]);
      }
    }
    if (decls.length) { scope = Object.create(scope); for (const [p, u] of decls) scope[`p:${p}`] = u; }
    const [prefix, local] = split(qname);
    const uri = scope[`p:${prefix}`];
    if (prefix && !uri) throw bad(`the prefix ${prefix} is not declared`);
    const attrs = [];
    for (const a of raw) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
      const [ap, al] = split(a.name);
      const au = ap ? scope[`p:${ap}`] : '';
      if (ap && !au) throw bad(`the prefix ${ap} is not declared`);
      if (attrs.some((x) => x.uri === au && x.local === al)) throw bad(`attribute ${a.name} appears twice`);
      attrs.push({ name: a.name, prefix: ap, local: al, uri: au, value: a.value });
    }
    const el = { name: qname, prefix, local, uri: uri || '', attrs, decls, scope, children: [], parent };
    if (s.startsWith('/>', i)) { i += 2; return el; }
    i++; // >
    for (;;) {
      if (i >= s.length) throw bad(`<${qname}> is not closed`);
      if (s.startsWith('</', i)) {
        i += 2;
        if (name() !== qname) throw bad(`</${qname}> was expected`);
        ws();
        if (s[i] !== '>') throw bad(`</${qname}> is not closed`);
        i++;
        return el;
      }
      if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) throw bad('an unclosed comment'); i = e + 3; continue; }
      if (s.startsWith('<![CDATA[', i)) { const e = s.indexOf(']]>', i + 9); if (e < 0) throw bad('an unclosed CDATA section'); el.children.push({ text: s.slice(i + 9, e) }); i = e + 3; continue; }
      if (s.startsWith('<?', i)) throw bad('processing instructions are not allowed');
      if (s.startsWith('<!', i)) throw bad('declarations are not allowed');
      if (s[i] === '<') { el.children.push(element(el, scope, depth + 1)); continue; }
      const e = s.indexOf('<', i);
      const end = e < 0 ? s.length : e;
      el.children.push({ text: decode(s.slice(i, end), false) });
      i = end;
    }
  };
  if (s.startsWith('<?xml', i) && ' \t\n?'.includes(s[i + 5])) { const e = s.indexOf('?>', i); if (e < 0) throw bad('an unclosed XML declaration'); i = e + 2; }
  misc();
  if (s[i] !== '<') throw bad('no root element');
  const root = element(null, root0, 0);
  misc();
  if (i !== s.length) throw bad('content after the root element');
  return root;
}

const elements = (el, uri, local) => el.children.filter((c) => c.name && (uri === undefined || (c.uri === uri && c.local === local)));
const attr = (el, local) => el.attrs.find((a) => a.local === local && !a.uri)?.value ?? null;
const text = (el) => el.children.map((c) => (c.name ? text(c) : c.text)).join('');
function walk(el, fn) { fn(el); for (const c of el.children) if (c.name) walk(c, fn); }
function one(el, uri, local, what) {
  const found = elements(el, uri, local);
  if (found.length !== 1) throw refused(found.length ? `${what} appears more than once` : `${what} is missing`);
  return found[0];
}

// ---------- Exclusive XML Canonicalization 1.0, without comments (http://www.w3.org/2001/10/xml-exc-c14n#) ----------
// `exclude` is the enveloped Signature element; `inclusive` the InclusiveNamespaces PrefixList.
const escAttr = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');
const escText = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export function excC14n(apex, { exclude = null, inclusive = [] } = {}) {
  let out = '';
  const visit = (el, rendered) => {
    if (el === exclude) return;
    const used = new Set([el.prefix]);
    for (const a of el.attrs) if (a.prefix) used.add(a.prefix);
    for (const p of inclusive) if (p === '' || el.scope[`p:${p}`] !== undefined) used.add(p);
    const decls = [];
    for (const p of used) {
      if (p === 'xml') continue;
      const uri = el.scope[`p:${p}`] || '';
      if ((rendered.get(p) || '') === uri) continue; // already in effect in the output
      decls.push([p, uri]);
    }
    decls.sort((a, b) => byCode(a[0], b[0]));
    const attrs = [...el.attrs].sort((a, b) => byCode(a.uri, b.uri) || byCode(a.local, b.local));
    out += `<${el.name}`;
    for (const [p, uri] of decls) out += ` ${p ? `xmlns:${p}` : 'xmlns'}="${escAttr(uri)}"`;
    for (const a of attrs) out += ` ${a.name}="${escAttr(a.value)}"`;
    out += '>';
    let inner = rendered;
    if (decls.length) { inner = new Map(rendered); for (const [p, uri] of decls) inner.set(p, uri); }
    for (const c of el.children) { if (c.name) visit(c, inner); else out += escText(c.text); }
    out += `</${el.name}>`;
  };
  visit(apex, new Map());
  return out;
}

// ---------- XML signature (enveloped, exc-c14n, RSA-SHA256/512) ----------
const b64bytes = (v, what) => {
  const clean = String(v).replace(/\s+/g, '');
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw refused(`${what} is not valid base64`);
  return Buffer.from(clean, 'base64');
};
const prefixList = (method) => {
  const inc = method.children.find((c) => c.name && c.uri === EXC_C14N && c.local === 'InclusiveNamespaces');
  const list = [...new Set(inc ? (attr(inc, 'PrefixList') || '').split(/\s+/).filter(Boolean) : [])];
  if (list.length > MAX_PREFIXES) throw refused('its PrefixList is too long'); // each one is looked up for every element
  return list.map((p) => (p === '#default' ? '' : p));
};
// Verifies that `sig` (a ds:Signature child of `target`) signs exactly `target` with one of `keys`.
function verifySignature(sig, target, keys, what) {
  const kids = elements(sig);
  const signedInfo = one(sig, NS.ds, 'SignedInfo', `the SignedInfo of the ${what} signature`);
  if (kids[0] !== signedInfo) throw refused(`the ${what} signature is malformed`);
  const cm = one(signedInfo, NS.ds, 'CanonicalizationMethod', 'CanonicalizationMethod');
  if (attr(cm, 'Algorithm') !== EXC_C14N) throw refused(`the ${what} signature uses an unsupported canonicalization (${attr(cm, 'Algorithm')}); use exclusive c14n`);
  const sm = attr(one(signedInfo, NS.ds, 'SignatureMethod', 'SignatureMethod'), 'Algorithm');
  const hash = SIGNATURE_METHODS[sm];
  if (!hash) throw refused(`the ${what} signature uses an unsupported algorithm (${sm}); use RSA-SHA256`);
  const ref = one(signedInfo, NS.ds, 'Reference', `the Reference of the ${what} signature`);
  const id = attr(target, 'ID');
  if (!id || attr(ref, 'URI') !== `#${id}`) throw refused(`the ${what} signature does not point at the ${what}`);
  let enveloped = false, c14n = null;
  const transforms = elements(ref, NS.ds, 'Transforms');
  if (transforms.length > 1) throw refused(`the ${what} signature is malformed`);
  for (const t of transforms.length ? elements(transforms[0], NS.ds, 'Transform') : []) {
    const alg = attr(t, 'Algorithm');
    if (alg === ENVELOPED && !enveloped) enveloped = true;
    else if (alg === EXC_C14N && !c14n) c14n = t;
    else throw refused(`the ${what} signature uses an unsupported transform (${alg})`);
  }
  if (!enveloped || !c14n) throw refused(`the ${what} signature must use the enveloped-signature and exclusive c14n transforms`);
  const digestHash = DIGEST_METHODS[attr(one(ref, NS.ds, 'DigestMethod', 'DigestMethod'), 'Algorithm')];
  if (!digestHash) throw refused(`the ${what} signature uses an unsupported digest; use SHA-256`);
  const expected = b64bytes(text(one(ref, NS.ds, 'DigestValue', 'DigestValue')), 'DigestValue');
  const actual = crypto.createHash(digestHash).update(excC14n(target, { exclude: sig, inclusive: prefixList(c14n) }), 'utf8').digest();
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw refused(`the ${what} was changed after it was signed`);
  const signature = b64bytes(text(one(sig, NS.ds, 'SignatureValue', 'SignatureValue')), 'SignatureValue');
  const signed = Buffer.from(excC14n(signedInfo, { inclusive: prefixList(cm) }), 'utf8');
  if (!keys.some((k) => { try { if (k.asymmetricKeyType !== 'rsa') return false; return crypto.verify(hash, signed, k, signature); } catch { return false; } })) throw refused(`the ${what} signature does not match the identity provider's certificate (SAML_IDP_CERT)`);
}

// ---------- configuration ----------
// SAML_IDP_CERT: one or more PEM certificates, or one bare base64 certificate (as in IdP metadata).
export function idpKeys(cert) {
  const raw = String(cert || '').replace(/\\n/g, '\n').trim();
  const blocks = raw.includes('-----BEGIN') ? [...raw.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)].map((m) => m[1]) : [raw];
  const keys = [];
  for (const b of blocks) {
    try { keys.push(new crypto.X509Certificate(Buffer.from(b.replace(/\s+/g, ''), 'base64')).publicKey); } catch { /* reported below */ }
  }
  if (!keys.length || keys.length !== blocks.length) throw setup('SAML_IDP_CERT is not a valid X.509 certificate. Copy the signing certificate from your identity provider (PEM, or the base64 text from its metadata).');
  return keys;
}
function config(env) {
  const ssoUrl = String(env.SAML_IDP_SSO_URL || '').trim();
  if (!ssoUrl || !env.SAML_IDP_CERT) throw setup("Sign-in with SAML isn't set up yet. Set SAML_IDP_SSO_URL and SAML_IDP_CERT in .env (from your identity provider's SAML app).");
  if (!/^https?:\/\/[^/]+/.test(ssoUrl)) throw setup('SAML_IDP_SSO_URL must be an http(s) address, such as https://idp.example.com/sso/saml.');
  return { ssoUrl, keys: idpKeys(env.SAML_IDP_CERT), idpEntityId: env.SAML_IDP_ENTITY_ID ? String(env.SAML_IDP_ENTITY_ID).trim() : null };
}

// ---------- reading a response ----------
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const time = (v, what) => { if (!v || !TIME.test(v)) throw refused(`${what} is not a valid time`); return Date.parse(v); };
const SAFE_KEY = (k) => k && !['__proto__', 'constructor', 'prototype'].includes(k);
const EMAIL_ATTRS = ['email', 'mail', 'emailAddress', 'urn:oid:0.9.2342.19200300.100.1.3', 'urn:oid:1.2.840.113549.1.9.1', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'];
const NAME_ATTRS = ['displayName', 'name', 'cn', 'urn:oid:2.16.840.1.113730.3.1.241', 'urn:oid:2.5.4.3', 'http://schemas.microsoft.com/identity/claims/displayname'];
const GIVEN_ATTRS = ['givenName', 'firstName', 'urn:oid:2.5.4.42', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'];
const SURNAME_ATTRS = ['sn', 'surname', 'lastName', 'urn:oid:2.5.4.4', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'];
const pick = (attrs, names) => names.map((n) => attrs[n]).find((v) => typeof v === 'string' && v.trim()) || null;
const looksLikeEmail = (v) => (typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null);

// Checks a decoded SAMLResponse and gives the profile: { provider: "saml", id (NameID), email, name, picture, attributes }.
// `sp`: { acsUrl, spEntityId, idpEntityId, keys, requestId, now }. `seen` remembers assertion ids (replays).
export function readResponse(xml, sp, seen = null) {
  const now = sp.now ?? Date.now();
  const root = parseXml(xml);
  if (root.uri !== NS.protocol || root.local !== 'Response') throw refused('it is not a SAML Response');
  if (attr(root, 'Version') !== '2.0') throw refused('it is not SAML 2.0');
  const status = one(root, NS.protocol, 'Status', 'Status');
  const code = attr(one(status, NS.protocol, 'StatusCode', 'StatusCode'), 'Value');
  if (code !== SUCCESS) {
    const sub = elements(elements(status, NS.protocol, 'StatusCode')[0], NS.protocol, 'StatusCode')[0];
    const short = (v) => String(v || '').split(':').pop().slice(0, 60);
    throw refused(`the identity provider did not sign the visitor in (${short(code)}${sub ? `/${short(attr(sub, 'Value'))}` : ''})`);
  }
  if (attr(root, 'InResponseTo') !== sp.requestId) throw refused('it answers a different sign-in request (InResponseTo)');
  if (attr(root, 'Destination') !== sp.acsUrl) throw refused(`it was sent to ${attr(root, 'Destination') ? 'another address' : 'no address'} (Destination must be ${sp.acsUrl})`);
  // Exactly one Assertion anywhere in the document, directly inside the Response; every ID unique.
  const ids = new Set();
  let assertions = 0, encrypted = false;
  walk(root, (el) => {
    for (const a of el.attrs) if (!a.uri && ['ID', 'Id', 'id'].includes(a.local)) {
      if (ids.has(a.value)) throw refused('two elements have the same ID');
      ids.add(a.value);
    }
    if (el.uri === NS.assertion && el.local === 'Assertion') assertions++;
    if (el.uri === NS.assertion && el.local === 'EncryptedAssertion') encrypted = true;
  });
  if (encrypted) throw refused('it contains an encrypted assertion, which Cluub does not support yet; turn off assertion encryption for this app in your identity provider');
  const assertion = elements(root, NS.assertion, 'Assertion')[0];
  if (assertions !== 1 || !assertion) throw refused(assertions ? 'it must contain exactly one Assertion, directly inside the Response' : 'it contains no Assertion');
  // The signature: on the Assertion, on the Response (which then covers the Assertion), or both. Unsigned is refused.
  const responseSigs = elements(root, NS.ds, 'Signature'), assertionSigs = elements(assertion, NS.ds, 'Signature');
  if (responseSigs.length > 1 || assertionSigs.length > 1) throw refused('it has more than one signature on one element');
  if (!responseSigs.length && !assertionSigs.length) throw refused('the assertion is not signed');
  if (responseSigs.length) verifySignature(responseSigs[0], root, sp.keys, 'Response');
  if (assertionSigs.length) verifySignature(assertionSigs[0], assertion, sp.keys, 'Assertion');
  if (attr(assertion, 'Version') !== '2.0') throw refused('the assertion is not SAML 2.0');
  // From here on, everything is read from `assertion`, the element whose signature (or whose parent's) was verified.
  const issuer = text(one(assertion, NS.assertion, 'Issuer', 'the Issuer of the assertion')).trim();
  if (sp.idpEntityId && issuer !== sp.idpEntityId) throw refused(`it was issued by ${issuer.slice(0, 200)}, not by SAML_IDP_ENTITY_ID`);
  const respIssuer = elements(root, NS.assertion, 'Issuer')[0];
  if (respIssuer && text(respIssuer).trim() !== issuer) throw refused('the Response and the Assertion name different issuers');
  const conditions = one(assertion, NS.assertion, 'Conditions', 'Conditions');
  const notBefore = attr(conditions, 'NotBefore'), notOnOrAfter = attr(conditions, 'NotOnOrAfter');
  if (notBefore && time(notBefore, 'NotBefore') > now + SAML_SKEW_MS) throw refused('the assertion is not valid yet (check the server clocks)');
  if (!notOnOrAfter) throw refused('the assertion has no expiry (NotOnOrAfter)');
  const expires = time(notOnOrAfter, 'NotOnOrAfter');
  if (expires <= now - SAML_SKEW_MS) throw refused('the assertion has expired');
  const audiences = elements(conditions, NS.assertion, 'AudienceRestriction');
  if (!audiences.length) throw refused('the assertion names no audience');
  for (const ar of audiences) {
    if (!elements(ar, NS.assertion, 'Audience').some((a) => text(a).trim() === sp.spEntityId)) throw refused(`it is meant for another app (Audience must be ${sp.spEntityId})`);
  }
  const subject = one(assertion, NS.assertion, 'Subject', 'Subject');
  const nameId = one(subject, NS.assertion, 'NameID', 'the NameID');
  const id = text(nameId).trim();
  if (!id) throw refused('the NameID is empty');
  const confirmed = elements(subject, NS.assertion, 'SubjectConfirmation').some((sc) => {
    if (attr(sc, 'Method') !== BEARER) return false;
    const d = elements(sc, NS.assertion, 'SubjectConfirmationData')[0];
    if (!d) return false;
    const until = attr(d, 'NotOnOrAfter');
    return attr(d, 'Recipient') === sp.acsUrl && attr(d, 'InResponseTo') === sp.requestId && !!until && time(until, 'SubjectConfirmationData NotOnOrAfter') > now - SAML_SKEW_MS
      && (!attr(d, 'NotBefore') || time(attr(d, 'NotBefore'), 'NotBefore') <= now + SAML_SKEW_MS);
  });
  if (!confirmed) throw refused(`no bearer SubjectConfirmation matches this sign-in (Recipient ${sp.acsUrl}, InResponseTo, NotOnOrAfter)`);
  // Replays: each assertion is accepted once, remembered until it expires.
  const assertionId = attr(assertion, 'ID');
  if (!assertionId) throw refused('the assertion has no ID');
  if (seen) {
    for (const [k, until] of seen) if (until <= now) seen.delete(k);
    if (seen.has(assertionId)) throw refused('this assertion was already used (replay)');
    seen.set(assertionId, Math.max(expires, now) + SAML_SKEW_MS);
  }
  const attributes = {};
  for (const st of elements(assertion, NS.assertion, 'AttributeStatement')) {
    for (const a of elements(st, NS.assertion, 'Attribute')) {
      const v = elements(a, NS.assertion, 'AttributeValue')[0];
      const value = v ? text(v) : null;
      for (const key of [attr(a, 'Name'), attr(a, 'FriendlyName')]) if (SAFE_KEY(key) && !Object.hasOwn(attributes, key)) attributes[key] = value;
    }
  }
  const email = (attr(nameId, 'Format') === EMAIL_FORMAT ? looksLikeEmail(id) : null) || looksLikeEmail(pick(attributes, EMAIL_ATTRS));
  const given = pick(attributes, GIVEN_ATTRS), surname = pick(attributes, SURNAME_ATTRS);
  const name = pick(attributes, NAME_ATTRS) || ([given, surname].filter(Boolean).join(' ') || null);
  return { provider: 'saml', id, email, name, picture: null, attributes };
}

// ---------- the request cookie (request id, RelayState, expiry), signed with CLUUB_SECRET ----------
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hmac = (secret, data) => crypto.createHmac('sha256', String(secret)).update(data).digest('base64url');
export function samlCookie(secret, state) {
  const body = b64u(JSON.stringify({ p: 'saml', ...state }));
  return `${body}.${hmac(secret, body)}`;
}
function readCookie(secret, cookie, now) {
  const expired = () => new CluubRuntimeError('This sign-in expired or was started in another browser. Please try again.', 400, { code: 'oauth_state' });
  const [body, sig] = String(cookie || '').split('.');
  if (!body || !sig) throw expired();
  const want = Buffer.from(hmac(secret, body)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw expired();
  let s = null;
  try { s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { /* expired */ }
  if (!s || s.p !== 'saml' || typeof s.id !== 'string' || !(s.exp > now)) throw expired();
  return s;
}

const escXml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const instant = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

// One per server: { start, finish, metadata }. `now` is for tests (a fixed clock).
export function createSaml({ now = () => Date.now() } = {}) {
  const seen = new Map();
  return {
    // The identity provider's address with a deflated AuthnRequest, and the cookie for the callback.
    start({ env, secret, acsUrl, spEntityId }) {
      const { ssoUrl } = config(env);
      const id = `_${crypto.randomBytes(20).toString('hex')}`, relay = crypto.randomBytes(16).toString('base64url');
      const xml = `<samlp:AuthnRequest xmlns:samlp="${NS.protocol}" xmlns:saml="${NS.assertion}" ID="${id}" Version="2.0" IssueInstant="${instant(now())}"`
        + ` Destination="${escXml(ssoUrl)}" AssertionConsumerServiceURL="${escXml(acsUrl)}" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">`
        + `<saml:Issuer>${escXml(spEntityId)}</saml:Issuer><samlp:NameIDPolicy AllowCreate="true"/></samlp:AuthnRequest>`;
      const q = new URLSearchParams({ SAMLRequest: zlib.deflateRawSync(Buffer.from(xml, 'utf8')).toString('base64'), RelayState: relay });
      return { location: `${ssoUrl}${ssoUrl.includes('?') ? '&' : '?'}${q}`, cookie: samlCookie(secret, { id, r: relay, exp: now() + 10 * 60000 }), id };
    },
    // Checks the posted SAMLResponse (form fields) against the cookie and gives the profile.
    finish({ env, secret, acsUrl, spEntityId, form, cookie }) {
      const t = now();
      const c = config(env);
      const state = readCookie(secret, cookie, t);
      const raw = form?.SAMLResponse;
      if (typeof raw !== 'string' || !raw) throw refused('no SAMLResponse was posted');
      if (raw.length > MAX_XML * 4 / 3 + 8) throw refused('the response is too large');
      if (form.RelayState !== undefined && form.RelayState !== state.r) throw refused('the RelayState does not match this sign-in');
      const xml = b64bytes(raw, 'SAMLResponse').toString('utf8');
      return readResponse(xml, { acsUrl, spEntityId, idpEntityId: c.idpEntityId, keys: c.keys, requestId: state.id, now: t }, seen);
    },
    // Service provider metadata, for setting the app up in the identity provider.
    metadata({ acsUrl, spEntityId }) {
      return `<?xml version="1.0" encoding="UTF-8"?>\n<md:EntityDescriptor xmlns:md="${NS.metadata}" entityID="${escXml(spEntityId)}">`
        + `<md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="${NS.protocol}">`
        + `<md:NameIDFormat>${EMAIL_FORMAT}</md:NameIDFormat>`
        + `<md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${escXml(acsUrl)}" index="0" isDefault="true"/>`
        + '</md:SPSSODescriptor></md:EntityDescriptor>\n';
    },
  };
}
