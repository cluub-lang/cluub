// What stands in for the world outside the reader's browser. Demos never call another server: every outside api, npm
// package and environment variable the examples mention has a made-up answer here, and the window says so.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const CITIES = { berlin: ['Berlin', 'Germany', 52.52, 13.41], lisbon: ['Lisbon', 'Portugal', 38.72, -9.14], bern: ['Bern', 'Switzerland', 46.95, 7.45], oslo: ['Oslo', 'Norway', 59.91, 10.75] };
const RATES = { USD: 1.08, GBP: 0.85 };

// wait: how long an answer takes, in milliseconds (long enough to see a spinner; the self-test doesn't wait).
export const standIn = (wait) => async (address, { method = 'GET', body = null } = {}) => {
  const url = new URL(address), q = url.searchParams, sent = body ? JSON.parse(body) : {};
  if (wait) await new Promise((r) => setTimeout(r, wait));
  switch (url.hostname) {
    case 'geocoding-api.open-meteo.com': {
      const c = CITIES[String(q.get('name')).toLowerCase()];
      return json(c ? { results: [{ name: c[0], country: c[1], latitude: c[2], longitude: c[3] }] } : {});
    }
    case 'api.open-meteo.com': return json({ latitude: Number(q.get('latitude')), longitude: Number(q.get('longitude')), current: { time: '2026-11-23T10:00', temperature_2m: 21.5, wind_speed_10m: 12 } });
    case 'weather.example.com': return json({ city: q.get('city'), temp: 21 });
    case 'rates.example.com': {
      if (url.pathname === '/latest') return json({ base: q.get('base'), rates: RATES });
      const value = RATES[q.get('currency')];
      return value ? json({ value }) : json({ error: 'Unknown currency' }, 404);
    }
    case 'payments.example.com': return json({ id: 'ch_1', amount: sent.amount, status: 'paid' });
    case 'api.github.com': {
      if (method === 'POST') return json({ number: 42, state: 'open', ...sent });
      return url.pathname.endsWith('/issues') ? json([{ number: 41, title: 'The export button crashes', state: q.get('state') || 'open' }]) : json({ full_name: url.pathname.replace('/repos/', ''), stars: 128 });
    }
    case 'api.example-crm.com': return json(method === 'POST' ? { id: '2', ...sent } : { id: url.pathname.split('/').pop(), name: 'Ada Lovelace', email: 'ada@example.com' });
    default: return json({ error: `This demo has no made-up answer for ${url.hostname}` }, 503);
  }
};

const slugify = (v) => String(v).normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').toLowerCase();
export const PACKAGES = {
  slugify: { default: slugify },
  'lodash-es': { kebabCase: slugify, sum: (l) => l.reduce((a, b) => a + b, 0) },
  'date-fns': { format: (d, pattern) => { const at = new Date(d); const two = (n) => String(n).padStart(2, '0'); return pattern.replace('yyyy', at.getUTCFullYear()).replace('MM', two(at.getUTCMonth() + 1)).replace('dd', two(at.getUTCDate())); } },
  ms: { default: (v) => { const m = String(v).match(/^([\d.]+)\s*(ms|s|m|h|d)/); return m ? Number(m[1]) * { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2]] : null; } },
};

// Made-up values: none of these is a real key or address.
export const ENV = { RATES_URL: 'https://rates.example.com', GITHUB_TOKEN: 'made-up', CRM_API_KEY: 'made-up', MAIL_FROM: 'hello@example.com', EMAIL_FROM: 'hello@example.com', SUPPORT_AI: 'openai', DATABASE_URL: 'made-up://example.com/shop', CLUUB_URL: 'https://shop.example.com' };

export const PROFILES = {
  saml: { id: 'ada@example.com', email: 'ada@example.com', name: 'Ada Lovelace', attributes: { department: 'Ops' } },
  any: { id: 'demo-1', email: 'ada@example.com', name: 'Ada Lovelace', picture: '' },
};
