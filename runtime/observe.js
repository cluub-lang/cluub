// Observability for the server: structured JSON logs (CLUUB_LOG=json), Prometheus metrics (/metrics with
// CLUUB_METRICS_TOKEN) and request traces (W3C traceparent, exported to an OpenTelemetry collector over
// OTLP/HTTP JSON when OTEL_EXPORTER_OTLP_ENDPOINT is set). No dependencies and no Node built-ins.
// Never logs headers, cookies, bodies or AI keys: only method, route, status, time and ids.

const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0'));
const hex = (n) => { let out = ''; for (const b of globalThis.crypto.getRandomValues(new Uint8Array(n))) out += HEX[b]; return out; };
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const label = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

// "00-<32 hex trace id>-<16 hex parent span id>-<flags>" -> {traceId, parentId, sampled}, or null.
export function parseTraceparent(v) {
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(String(v || '').trim());
  if (!m || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], parentId: m[2], sampled: (parseInt(m[3], 16) & 1) === 1 };
}

export function createObserver({ env = {}, app = 'cluub-app', fetchImpl = globalThis.fetch, write = (line) => console.log(line), now = () => Date.now() } = {}) {
  const json = String(env.CLUUB_LOG || '').toLowerCase() === 'json';
  const requests = new Map(); // "method route status" -> count
  const durations = new Map(); // route -> {buckets[], sum, count}
  const counters = { ai_calls: 0, errors: 0 };
  const started = now();

  // ---- traces ----
  const endpoint = String(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (env.OTEL_EXPORTER_OTLP_ENDPOINT ? `${String(env.OTEL_EXPORTER_OTLP_ENDPOINT).replace(/\/+$/, '')}/v1/traces` : ''));
  const otlpHeaders = Object.fromEntries(String(env.OTEL_EXPORTER_OTLP_HEADERS || '').split(',').map((kv) => kv.split('=')).filter(([k, v]) => k && v !== undefined).map(([k, ...v]) => [k.trim(), decodeURIComponent(v.join('=').trim())]));
  const service = String(env.OTEL_SERVICE_NAME || app);
  let spans = [], timer = null;
  const flush = async () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!spans.length || !endpoint) return;
    const batch = spans; spans = [];
    const body = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] }, scopeSpans: [{ scope: { name: 'cluub' }, spans: batch }] }] };
    try {
      const r = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...otlpHeaders }, body: JSON.stringify(body) });
      if (!r.ok) log('warn', { message: `trace export to the OpenTelemetry collector failed with status ${r.status}` });
    } catch (e) { log('warn', { message: `trace export to the OpenTelemetry collector failed: ${e.message}` }); }
  };
  const attr = (key, v) => ({ key, value: typeof v === 'number' ? { intValue: String(v) } : { stringValue: String(v) } });

  function log(level, fields) {
    if (!json) return false;
    write(JSON.stringify({ time: new Date(now()).toISOString(), level, ...fields }));
    return true;
  }

  return {
    json,
    log,
    // A request starts: its trace context (continuing the caller's traceparent when it sent one).
    start(headers = {}) {
      const parent = parseTraceparent(headers.traceparent);
      let traceId = parent?.traceId, spanId; // made when something asks for them: most requests are never traced
      return { get traceId() { return (traceId ||= hex(16)); }, get spanId() { return (spanId ||= hex(8)); }, parentId: parent?.parentId || null, t0: now() };
    },
    traceparent: (t) => `00-${t.traceId}-${t.spanId}-01`,
    // A request ended. route is the route's path pattern ("/api/todos/{id}"), never the raw address.
    finish(t, { method, route, status, error }) {
      const ms = now() - t.t0;
      const key = `${method} ${route} ${status}`;
      requests.set(key, (requests.get(key) || 0) + 1);
      let d = durations.get(route);
      if (!d) durations.set(route, (d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }));
      BUCKETS.forEach((b, i) => { if (ms / 1000 <= b) d.buckets[i]++; });
      d.sum += ms / 1000; d.count++;
      if (status >= 500) counters.errors++;
      if (json) log(status >= 500 ? 'error' : 'info', { msg: 'request', method, route, status, ms, trace_id: t.traceId, span_id: t.spanId, ...(error ? { error } : {}) });
      if (endpoint) {
        spans.push({
          traceId: t.traceId, spanId: t.spanId, ...(t.parentId ? { parentSpanId: t.parentId } : {}),
          name: `${method} ${route}`, kind: 2, startTimeUnixNano: String(BigInt(t.t0) * 1000000n), endTimeUnixNano: String(BigInt(now()) * 1000000n),
          attributes: [attr('http.request.method', method), attr('http.route', route), attr('http.response.status_code', status)],
          status: status >= 500 ? { code: 2 } : { code: 0 },
        });
        if (spans.length >= 100) flush();
        else if (!timer) { timer = setTimeout(flush, 5000); timer.unref?.(); }
      }
    },
    ai() { counters.ai_calls++; },
    flush,
    // Prometheus text format (version 0.0.4).
    metrics(extra = {}) {
      const out = [];
      out.push('# HELP cluub_http_requests_total Requests answered, by method, route and status.', '# TYPE cluub_http_requests_total counter');
      for (const [k, n] of requests) { const [m, r, s] = k.split(' '); out.push(`cluub_http_requests_total{method="${label(m)}",route="${label(r)}",status="${s}"} ${n}`); }
      out.push('# HELP cluub_http_request_duration_seconds Time to answer a request, by route.', '# TYPE cluub_http_request_duration_seconds histogram');
      for (const [r, d] of durations) {
        BUCKETS.forEach((b, i) => out.push(`cluub_http_request_duration_seconds_bucket{route="${label(r)}",le="${b}"} ${d.buckets[i]}`));
        out.push(`cluub_http_request_duration_seconds_bucket{route="${label(r)}",le="+Inf"} ${d.count}`);
        out.push(`cluub_http_request_duration_seconds_sum{route="${label(r)}"} ${Math.round(d.sum * 1e6) / 1e6}`, `cluub_http_request_duration_seconds_count{route="${label(r)}"} ${d.count}`);
      }
      out.push('# HELP cluub_ai_calls_total ask ai and stream ai calls.', '# TYPE cluub_ai_calls_total counter', `cluub_ai_calls_total ${counters.ai_calls}`);
      out.push('# HELP cluub_server_errors_total Requests answered with a 5xx status.', '# TYPE cluub_server_errors_total counter', `cluub_server_errors_total ${counters.errors}`);
      out.push('# HELP cluub_uptime_seconds Seconds since the server started.', '# TYPE cluub_uptime_seconds gauge', `cluub_uptime_seconds ${Math.round((now() - started) / 1000)}`);
      for (const [name, [help, type, value]] of Object.entries(extra)) out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, `${name} ${value}`);
      return out.join('\n') + '\n';
    },
  };
}
