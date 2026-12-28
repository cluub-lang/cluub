// Cluub AI: one `ask ai` for every provider. Zero dependencies (uses fetch).
//   ask ai "Summarize {text}"
//   ask ai "Extract the contact" -> Contact      (typed: validated, retried on a bad reply)
//   ask ai "List the tasks" -> list of Task
//   ask ai "Is this a bug or a feature?" as one of ["bug", "feature"]
//   ask ai "Translate {t}" using "openai"        (or "ollama:llama3.2", "claude:claude-sonnet-5-5")
import { AIError, AIKeyRequired } from './errors.js';

export const PROVIDERS = {
  claude: { key: 'ANTHROPIC_API_KEY', model: 'claude-opus-5-5' },
  openai: { key: 'OPENAI_API_KEY', model: 'gpt-4.1-mini' },
  gemini: { key: 'GEMINI_API_KEY', model: 'gemini-2.5-flash' },
  ollama: { key: null, model: 'llama3.2' },
};

export const USER_KEY_PROVIDERS = ['claude', 'openai', 'gemini'];

// settings.aiKeys decides whose key pays for AI calls:
//   "server" (default): the developer's key from .env / the environment
//   "user":   each end user's own key, sent with their request; required
//   "either": the end user's key when they gave one, otherwise the server key
// userKey() returns { provider, key } for the current request, or null.
// Recorded replies make AI deterministic in tests:
//   replies: [{ prompt, system?, reply }]  answers matched by exact prompt (and system); used before any provider
//   onReply(entry):                        called with every real reply, so `cluub test --record-ai` can save it
// With fake: true, a prompt that has no recording gets the built-in fake answer (never the network).
export function createAI({ env = {}, settings = {}, fake = false, fetchImpl, userKey = () => null, replies = null, onReply = null } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;

  function pick(using) {
    const mode = settings.aiKeys || 'server';
    const own = mode === 'server' ? null : userKey();
    if (mode === 'user' && !own) throw new AIKeyRequired('This feature uses your own AI key. Add your key in the app, then try again.');
    if (own) {
      const provider = normalize(own.provider);
      if (!USER_KEY_PROVIDERS.includes(provider)) throw new AIKeyRequired(`Unsupported AI provider "${own.provider}" for your key. Use one of: ${USER_KEY_PROVIDERS.join(', ')}.`);
      const [uProvider, uModel] = splitSpec(using || '');
      const model = (uProvider === provider && uModel) || env[`CLUUB_${provider.toUpperCase()}_MODEL`] || PROVIDERS[provider].model;
      return { provider, model, key: own.key };
    }
    let spec = using || env.CLUUB_AI || settings.ai;
    if (!spec) spec = Object.keys(PROVIDERS).find((p) => PROVIDERS[p].key && env[PROVIDERS[p].key]) || 'ollama';
    const colon = String(spec).indexOf(':');
    let provider = colon < 0 ? String(spec) : String(spec).slice(0, colon);
    let model = colon < 0 ? '' : String(spec).slice(colon + 1);
    provider = provider.toLowerCase();
    if (provider === 'anthropic') provider = 'claude';
    if (provider === 'google') provider = 'gemini';
    if (!PROVIDERS[provider]) throw new AIError(`Unknown AI provider "${provider}". Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);
    model = model || (provider === (settings.ai || '').split(':')[0] && settings.aiModel) || env[`CLUUB_${provider.toUpperCase()}_MODEL`] || PROVIDERS[provider].model;
    const keyName = PROVIDERS[provider].key;
    const key = keyName ? env[keyName] : null;
    if (keyName && !key) throw new AIError(`No API key for ${provider}. Run "cluub ai set ${provider}" (or add ${keyName}=... to .env). Never put keys in code.`);
    return { provider, model, key };
  }

  function normalize(p) { p = String(p || '').toLowerCase(); return p === 'anthropic' ? 'claude' : p === 'google' ? 'gemini' : p; }
  function splitSpec(spec) { const i = String(spec).indexOf(':'); return i < 0 ? [normalize(spec), ''] : [normalize(String(spec).slice(0, i)), String(spec).slice(i + 1)]; }

  async function post(url, headers, body, provider) {
    let res;
    try {
      res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout?.(120000) });
    } catch (e) {
      throw new AIError(provider === 'ollama'
        ? `Could not reach Ollama at ${env.OLLAMA_HOST || 'http://localhost:11434'}. Start it with \`ollama serve\`, or set CLUUB_AI=claude in .env.`
        : `Could not reach ${provider}: ${e.message}`);
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok) {
      const detail = json?.error?.message || json?.error || text.slice(0, 200);
      const hint = res.status === 401 ? ' Check that your API key is correct.' : res.status === 429 ? ' You hit a rate limit; wait a moment and try again.' : '';
      throw new AIError(`${provider} returned ${res.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}.${hint}`);
    }
    return json;
  }

  // The HTTP request for one prompt, per provider. stream: ask for the reply in pieces.
  function requestFor(provider, model, key, prompt, system, stream) {
    const msgs = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
    if (provider === 'claude') return { url: 'https://api.anthropic.com/v1/messages', headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' },
      body: { model, max_tokens: 16000, ...(system ? { system } : {}), messages: [{ role: 'user', content: prompt }], ...(stream ? { stream: true } : {}) } };
    if (provider === 'openai') return { url: 'https://api.openai.com/v1/chat/completions', headers: { authorization: `Bearer ${key}` }, body: { model, messages: msgs, ...(stream ? { stream: true } : {}) } };
    if (provider === 'gemini') return { url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, headers: { 'x-goog-api-key': key },
      body: { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: 'user', parts: [{ text: prompt }] }] } };
    return { url: `${env.OLLAMA_HOST || 'http://localhost:11434'}/api/chat`, headers: {}, body: { model, stream: !!stream, messages: msgs } };
  }

  async function complete(prompt, system, using) {
    const { provider, model, key } = pick(using);
    const rq = requestFor(provider, model, key, prompt, system, false);
    const j = await post(rq.url, rq.headers, rq.body, provider);
    if (provider === 'claude') {
      if (j.stop_reason === 'refusal') throw new AIError(`Claude declined this request${j.stop_details?.explanation ? `: ${j.stop_details.explanation}` : '.'}`);
      return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    }
    if (provider === 'openai') return j.choices?.[0]?.message?.content ?? '';
    if (provider === 'gemini') return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    return j.message?.content ?? '';
  }

  // The reply in pieces as the provider sends them (SSE for Claude, OpenAI and Gemini; NDJSON for Ollama).
  async function* streamComplete(prompt, system, using) {
    const { provider, model, key } = pick(using);
    const rq = requestFor(provider, model, key, prompt, system, true);
    let res;
    try { res = await doFetch(rq.url, { method: 'POST', headers: { 'content-type': 'application/json', ...rq.headers }, body: JSON.stringify(rq.body), signal: AbortSignal.timeout?.(120000) }); }
    catch (e) { throw new AIError(provider === 'ollama' ? `Could not reach Ollama at ${env.OLLAMA_HOST || 'http://localhost:11434'}. Start it with \`ollama serve\`, or set CLUUB_AI=claude in .env.` : `Could not reach ${provider}: ${e.message}`); }
    if (!res.ok) {
      const text = await res.text();
      let json; try { json = JSON.parse(text); } catch { json = null; }
      const detail = json?.error?.message || json?.error || text.slice(0, 200);
      throw new AIError(`${provider} returned ${res.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}.${res.status === 401 ? ' Check that your API key is correct.' : res.status === 429 ? ' You hit a rate limit; wait a moment and try again.' : ''}`);
    }
    const piece = (j) => (provider === 'claude' ? (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' ? j.delta.text : '')
      : provider === 'openai' ? j.choices?.[0]?.delta?.content || ''
      : provider === 'gemini' ? (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('')
      : j.message?.content || '');
    const decoder = new TextDecoder();
    // The text of one line. A provider that runs into trouble part-way says so in a line of its own: the reply failed.
    const textOf = (line) => {
      if (provider !== 'ollama') { if (!line.startsWith('data:')) return ''; line = line.slice(5).trim(); }
      if (!line || line === '[DONE]') return '';
      let j; try { j = JSON.parse(line); } catch { return ''; }
      if (j?.error || j?.type === 'error') { const why = j.error?.message || j.error; throw new AIError(`${provider} stream failed: ${typeof why === 'string' ? why : why ? JSON.stringify(why) : 'unknown error'}`); }
      return piece(j);
    };
    let buf = '';
    for await (const bytes of res.body) {
      buf += decoder.decode(bytes, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const text = textOf(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1);
        if (text) yield text;
      }
    }
    const rest = textOf(buf.trim()); // a last line without a line end
    if (rest) yield rest;
  }

  // One reply for one prompt: a recording, else null in fake mode, else the provider.
  async function answer(prompt, system, using) {
    const hit = replies?.find((r) => r.prompt === prompt && (r.system || null) === (system || null));
    if (hit) return String(hit.reply);
    if (fake) return null;
    const reply = await complete(prompt, system, using);
    onReply?.({ prompt, ...(system ? { system } : {}), reply });
    return reply;
  }

  // A recording or the fake AI, replayed word by word so streaming code paths run in tests too.
  async function* words(text) { for (const w of String(text).match(/\S+\s*|\s+/g) || []) yield w; }
  async function* streamReply(prompt, opts) {
    const hit = replies?.find((r) => r.prompt === prompt && (r.system || null) === (opts.system || null));
    if (hit) { yield* words(hit.reply); return; }
    if (fake) { yield* words(`AI reply to: ${prompt.slice(0, 60)}`); return; }
    let full = '';
    for await (const piece of streamComplete(prompt, opts.system, opts.using)) { full += piece; yield piece; }
    onReply?.({ prompt, ...(opts.system ? { system: opts.system } : {}), reply: full });
  }

  // aiCache "1 hour": the same prompt (and system text) to the same model is answered from memory for that
  // long. Only replies paid with the server's key are kept (an end user's own key is never reused for
  // someone else), never tool conversations, at most 1000 replies (the oldest go first).
  const cache = new Map();
  async function cachedAnswer(prompt, system, using) {
    const cacheMs = parseCacheTime(settings.aiCache); // settings are filled in after the program loads
    if (!cacheMs || fake) return answer(prompt, system, using);
    let key = null;
    try { const p = pick(using); if (!(settings.aiKeys !== 'server' && userKey() && p.key === userKey()?.key)) key = JSON.stringify([p.provider, p.model, system || null, prompt]); } catch { /* answer() reports it */ }
    const now = Date.now();
    const hit = key && cache.get(key);
    if (hit && hit.until > now) { cache.delete(key); cache.set(key, hit); return hit.reply; } // most recently used last
    const reply = await answer(prompt, system, using);
    if (key && reply !== null) {
      cache.set(key, { reply, until: now + cacheMs });
      if (cache.size > 1000) cache.delete(cache.keys().next().value);
    }
    return reply;
  }
  // A reply the caller rejected (not one of the options, invalid JSON) must not be served again.
  cachedAnswer.forget = (prompt, system, using) => {
    try { const p = pick(using); cache.delete(JSON.stringify([p.provider, p.model, system || null, prompt])); } catch { /* nothing cached */ }
  };
  // aiFast "claude:claude-haiku-5-5": simple questions (`as one of`, `as bool`, `as number`) and `using "fast"`
  // go to this cheaper, faster model; everything else to the default.
  const route = (opts) => {
    if (opts.using === 'fast') return { ...opts, using: settings.aiFast || undefined };
    if (!opts.using && settings.aiFast && !opts.tools?.length && (opts.oneOf || ['bool', 'number'].includes(opts.as?.name))) return { ...opts, using: settings.aiFast };
    return opts;
  };

  return {
    fake,
    route,
    clearCache: () => cache.clear(),
    // `stream ai`: an async iterable of text pieces. Nothing is sent until someone reads it.
    stream(prompt, opts = {}) {
      prompt = String(prompt ?? '');
      opts = route(opts);
      return { cluubStream: true, [Symbol.asyncIterator]: () => streamReply(prompt, opts)[Symbol.asyncIterator]() };
    },
    async ask(prompt, opts = {}, models = {}) {
      prompt = String(prompt ?? '');
      opts = route(opts);
      if (opts.tools?.length) return askWithTools(prompt, opts, models, answer);
      if (opts.oneOf) return askOneOf(prompt, opts, cachedAnswer);
      if (opts.as) return askStructured(prompt, opts, models, cachedAnswer);
      return (await cachedAnswer(prompt, opts.system, opts.using)) ?? `AI reply to: ${prompt.slice(0, 60)}`;
    },
  };
}

// "1 hour", "30 minutes", "1 day" (app setting aiCache) -> milliseconds, or null.
export function parseCacheTime(v) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(seconds?|minutes?|hours?|days?)\s*$/i.exec(String(v ?? ''));
  return m && Number(m[1]) > 0 ? Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2][0].toLowerCase()] : null;
}

async function askOneOf(prompt, opts, answer) {
  const options = opts.oneOf.map(String);
  const reply = await answer(`${prompt}\n\nAnswer with exactly one of these options and nothing else: ${options.join(', ')}`, opts.system, opts.using);
  if (reply === null) return options[0];
  const said = reply.trim();
  const exact = options.find((o) => o.toLowerCase() === said.toLowerCase().replace(/[."']/g, ''));
  if (exact) return exact;
  const loose = options.find((o) => said.toLowerCase().includes(o.toLowerCase()));
  if (loose) return loose;
  answer.forget?.(`${prompt}\n\nAnswer with exactly one of these options and nothing else: ${options.join(', ')}`, opts.system, opts.using);
  throw new AIError(`The AI answered "${said.slice(0, 80)}", which is not one of: ${options.join(', ')}.`);
}

function describeField(f, models) {
  const t = f.type;
  const JSONTYPE = { number: 'number', bool: 'true or false', email: 'email address string', url: 'URL string', date: 'ISO date string' };
  const d = t.name === 'list' ? `array of ${t.of ? (models[t.of.name] ? `${t.of.name} objects` : JSONTYPE[t.of.name] || 'strings') : 'values'}`
    : models[t.name] ? `${t.name} object` : JSONTYPE[t.name] || 'string';
  const rules = [];
  if (f.required) rules.push('required');
  if (f.oneOf) rules.push(`one of ${f.oneOf.map((x) => JSON.stringify(x)).join(', ')}`);
  if (f.min != null) rules.push(`min ${f.min}`);
  if (f.max != null) rules.push(`max ${f.max}`);
  return `"${f.name}": ${d}${rules.length ? ` (${rules.join(', ')})` : ''}`;
}

export function describeType(type, models) {
  if (type.name === 'list') return `a JSON array of ${describeType(type.of || { name: 'text' }, models)}`;
  const M = models[type.name];
  if (M) {
    const nested = M.def.fields.map((f) => (f.type.name === 'list' ? f.type.of : f.type)).filter((t) => t && models[t.name] && t.name !== type.name);
    const extra = [...new Set(nested.map((t) => t.name))].map((n) => `; each ${n} object has { ${models[n].def.fields.map((f) => describeField(f, models)).join(', ')} }`).join('');
    return `a JSON object with exactly these fields { ${M.def.fields.map((f) => describeField(f, models)).join(', ')} }${extra}`;
  }
  return { number: 'a JSON number', bool: 'true or false', text: 'a JSON string' }[type.name] || 'JSON';
}

export const AI_RETRIES = 2;

// Parse and validate one reply against the wanted type. Throws a readable message the AI can act on.
function build(raw, type, models) {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let data;
  try { data = JSON.parse(cleaned); } catch { throw new Error('the reply was not valid JSON'); }
  const one = (M, x, where) => {
    try { return new M(x); } catch (e) { throw new Error(`${where}${e.message}`); }
  };
  if (type.name === 'list') {
    if (!Array.isArray(data)) throw new Error('expected a JSON array');
    const IM = models[type.of?.name];
    return data.map((x, i) => (IM ? one(IM, x, `item ${i + 1}: `) : x));
  }
  const M = models[type.name];
  if (M) return one(M, data, '');
  if (type.name === 'number' && typeof data !== 'number') throw new Error('expected a JSON number');
  return data;
}

async function askStructured(prompt, opts, models, answer) {
  const instruction = `${prompt}\n\nReply with only ${describeType(opts.as, models)}. No explanation, no markdown.`;
  const label = opts.as.name === 'list' ? `list of ${opts.as.of?.name}` : opts.as.name;
  let lastErr, lastReply;
  for (let attempt = 0; attempt <= AI_RETRIES; attempt++) {
    const ask = attempt ? `${instruction}\n\nYour previous reply was:\n${lastReply.slice(0, 2000)}\n\nIt was rejected: ${lastErr}. Reply again with corrected JSON only.` : instruction;
    const raw = await answer(ask, opts.system, opts.using);
    if (raw === null) {
      if (attempt) break; // replaying: the retry was never recorded
      const M = models[opts.as.name];
      if (opts.as.name === 'list') { const IM = models[opts.as.of?.name]; return IM ? [IM.sample()] : []; }
      return M ? M.sample() : opts.as.name === 'number' ? 0 : '';
    }
    try { return build(raw, opts.as, models); } catch (e) { lastErr = e.message; lastReply = raw; answer.forget?.(ask, opts.system, opts.using); }
  }
  throw new AIError(`The AI did not return a valid ${label} after ${AI_RETRIES + 1} tries: ${lastErr}.`);
}

// ---------- tools: the AI may call service actions ----------
// A JSON protocol that works the same with every provider (and with recordings and the fake AI):
// each turn the AI replies {"tool": "Service.action", "args": {...}} or {"answer": ...}.
export const AI_TOOL_STEPS = 6;

function toolLine(t) {
  const ps = t.params.map((p) => `${p.name}: ${p.type.name === 'list' ? `list of ${p.type.of?.name || 'any'}` : p.type.name}${p.optional ? '?' : ''}`).join(', ');
  return `- ${t.name}(${ps})${t.about ? `: ${t.about}` : ''}`;
}

async function askWithTools(prompt, opts, models, answer) {
  const wanted = opts.as ? describeType(opts.as, models) : 'a JSON string';
  const intro = `${prompt}\n\nYou can call these tools:\n${opts.tools.map(toolLine).join('\n')}\n\n` +
    `Reply with only JSON. To call a tool: {"tool": "<name>", "args": {"<parameter>": <value>}}. ` +
    `When you know the final answer: {"answer": <answer>}, where <answer> is ${wanted}.`;
  const log = [];
  for (let step = 0; step < AI_TOOL_STEPS; step++) {
    const raw = await answer(log.length ? `${intro}\n\n${log.join('\n')}\n\nReply with the next JSON.` : intro, opts.system, opts.using);
    if (raw === null) return askStructuredOrText(prompt, opts, models, answer); // fake AI: no tool calls
    let msg;
    try { msg = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim()); } catch { msg = null; }
    if (typeof msg !== 'object') msg = null; // plain JSON text or a number
    if (msg && 'answer' in msg) {
      const value = msg.answer;
      if (!opts.as) return typeof value === 'string' ? value : JSON.stringify(value);
      try { return build(JSON.stringify(value), opts.as, models); } catch (e) { log.push(`Your answer was rejected: ${e.message}. Fix it.`); continue; }
    }
    const tool = msg && opts.tools.find((t) => t.name === msg.tool);
    if (!tool) { log.push(msg?.tool ? `There is no tool "${msg.tool}". Use one of: ${opts.tools.map((t) => t.name).join(', ')}.` : 'That was not valid JSON for a tool call or an answer.'); continue; }
    const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
    let result;
    try { result = { ok: await tool.run(...tool.params.map((p) => args[p.name])) }; }
    catch (e) { result = { error: e.message }; }
    log.push(`You called ${tool.name}(${JSON.stringify(args)}). ${result.error ? `It failed: ${result.error}` : `It returned: ${JSON.stringify(result.ok ?? null).slice(0, 4000)}`}`);
  }
  throw new AIError(`The AI did not finish within ${AI_TOOL_STEPS} steps.`);
}

function askStructuredOrText(prompt, opts, models, answer) {
  if (opts.as) return askStructured(prompt, opts, models, answer);
  return `AI reply to: ${prompt.slice(0, 60)}`;
}
