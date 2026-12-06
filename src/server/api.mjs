// The optional local REST API behind `spartanatlas serve`.
//
// Off unless the user starts it. Read-only: it answers GET requests from the
// inventory already on disk and never writes, runs discovery or contacts a network
// service. It is built to be safe on a shared workstation:
//
//   - listens on 127.0.0.1 unless the user passes --allow-remote (the CLI decides);
//   - every request needs the bearer token, compared in constant time;
//   - the Host header must name this computer (a web page elsewhere cannot reach
//     the API by pointing its own domain name at 127.0.0.1: DNS rebinding);
//   - no CORS headers are sent, so a browser does not hand responses to other sites;
//   - every response is JSON and passes through redact() (src/report/facts.mjs);
//   - nothing is read from disk per request: there are no file paths in the API, so
//     a resource ID such as "../../etc/passwd" is only a name that matches nothing.
//
// node:http only. No dependency.

import { createServer } from 'node:http';
import { resourceCounts } from '../graph/child-records.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname, networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { redact } from '../report/facts.mjs';
import { FINDING_KINDS } from '../graph/graph.mjs';
import { findNodes, dependenciesOf, dependentsOf, blastRadius, accountName } from '../analysis/trace.mjs';
import { searchResources } from '../analysis/search.mjs';
import { summarize } from '../analysis/summary.mjs';
import { costState, analyzeCosts } from '../analysis/cost.mjs';
import { AutomationError } from '../automation/log.mjs';

export const API_VERSION = 'v1';
export const TOKEN_ENV = 'SPARTANATLAS_API_TOKEN';
export const MIN_TOKEN_LENGTH = 32;
export const LIMITS = Object.freeze({
  urlLength: 2048,        // longest request target accepted
  headerBytes: 8192,      // all request headers together
  headersTimeoutMs: 5000, // time to send the headers
  requestTimeoutMs: 10000, // time to send the whole request
  idleTimeoutMs: 15000,   // a connection with no activity is closed
  keepAliveMs: 2000,
  checkIntervalMs: 1000,  // how often the two time limits above are checked: they are enforced within this much
  connections: 64,
  refusedLogged: 20,      // refused requests written to the log in one window; the rest are counted
  refusedLogWindowMs: 10000,
  pageSize: 100,          // default number of items in a list
  maxPageSize: 1000,
  maxDepth: 50,
  idLength: 1024,
  searchLength: 200,
  shutdownMs: 3000,       // open connections are closed after this long on shutdown
});

/** How many Host headers a request carries (Node's parsed headers keep only the first). */
function hostHeaderCount(req) {
  let n = 0;
  const raw = req.rawHeaders ?? [];
  for (let i = 0; i < raw.length; i += 2) if (String(raw[i]).toLowerCase() === 'host') n++;
  return n;
}

/** A new random token: 256 bits, safe in a header and in a shell. */
export const newToken = () => randomBytes(32).toString('base64url');

/** The token from the environment, checked. Null when the variable is not set. */
export function tokenFromEnv(env = process.env) {
  const t = env[TOKEN_ENV];
  if (t === undefined || t === '') return null;
  if (t.length < MIN_TOKEN_LENGTH || !/^[A-Za-z0-9._~+\/=-]+$/.test(t)) {
    throw new AutomationError('SA_API_TOKEN_WEAK', `${TOKEN_ENV} must be at least ${MIN_TOKEN_LENGTH} characters of letters, digits and . _ ~ + / = - only. Leave it unset to have a random token made at start.`, { exitCode: 2 });
  }
  return t;
}

/** Is `host` an address of this computer only (loopback)? */
export function isLoopbackHost(host) {
  const h = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost') return true;
  if (isIP(h) === 4) return h.startsWith('127.');
  if (isIP(h) === 6) return h === '::1' || h === '0:0:0:0:0:0:0:1' || /^::ffff:127\./.test(h);
  return false;
}

/**
 * The address to listen on, or an error when it is not this computer and remote
 * access was not asked for.
 * @throws AutomationError SA_API_HOST_REFUSED (exit code 2)
 */
export function checkBindHost(host = '127.0.0.1', { allowRemote = false } = {}) {
  const h = String(host).trim();
  if (isLoopbackHost(h)) return { host: h === 'localhost' ? '127.0.0.1' : h.replace(/^\[|\]$/g, ''), remote: false };
  if (!allowRemote) {
    throw new AutomationError('SA_API_HOST_REFUSED', `serve listens on this computer only (127.0.0.1). "${h.slice(0, 80)}" would let other computers connect. If that is what you want, add --allow-remote and read the warning it prints.`, { exitCode: 2 });
  }
  if (isIP(h.replace(/^\[|\]$/g, '')) === 0 && !/^[A-Za-z0-9.-]{1,253}$/.test(h)) {
    throw new AutomationError('SA_API_HOST_REFUSED', '--host must be an IP address or a host name.', { exitCode: 2 });
  }
  return { host: h.replace(/^\[|\]$/g, ''), remote: true };
}

const lower = (v) => String(v ?? '').toLowerCase();
const digest = (s) => createHash('sha256').update(String(s), 'utf8').digest();

/** Constant-time comparison of two tokens: both are hashed first, so length does not leak either. */
export function tokenMatches(presented, expectedDigest) {
  if (typeof presented !== 'string' || presented.length === 0 || presented.length > 4096) {
    // Still do a comparison, so that a missing token takes as long as a wrong one.
    timingSafeEqual(expectedDigest, expectedDigest);
    return false;
  }
  return timingSafeEqual(digest(presented), expectedDigest);
}

/** Host header -> { name, port } in lower case, or null when it cannot be read. */
export function parseHostHeader(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(value.trim());
  if (!m) return null;
  return { name: m[1].toLowerCase().replace(/^\[|\]$/g, ''), port: m[2] === undefined ? null : Number(m[2]) };
}

/** Names by which this server may be addressed. Anything else in a Host header is refused. */
function allowedHostNames(bindHost, remote) {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  if (!remote) return names;
  const add = (n) => { if (n) names.add(String(n).toLowerCase().replace(/%.*$/, '')); };
  if (bindHost === '0.0.0.0' || bindHost === '::') {
    for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) add(i.address);
    add(hostname());
  } else add(bindHost);
  return names;
}

class HttpError extends Error {
  constructor(status, code, message, extra = undefined) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

const compact = (graph, n) => ({
  id: n.id,
  nativeId: n.nativeId ?? null,
  name: n.name,
  type: n.type,
  typeLabel: n.typeLabel,
  category: n.category ?? null,
  group: n.scope?.group ?? null,
  account: n.scope?.account ?? null,
  accountName: n.scope?.account ? accountName(graph, n.scope.account) : null,
  region: n.scope?.region ?? null,
  status: n.status,
  href: `/${API_VERSION}/resources/${encodeURIComponent(n.id)}`,
});

const entryOf = (graph, e) => ({ resource: compact(graph, e.node), hops: e.hops, basis: e.basis, inferred: e.inferred, throughUnresolved: e.throughUnresolved, path: e.path });

/** The OpenAPI 3.1 description of the API. */
export function openApiDocument({ version = '0.0.0', hasCost = false, hasStore = false } = {}) {
  const json = (description, schema = { type: 'object' }) => ({ description, content: { 'application/json': { schema } } });
  const error = (description) => json(description, { $ref: '#/components/schemas/Error' });
  const common = { 400: error('The request is not understood.'), 401: error('The bearer token is missing or wrong.'), 421: error('The Host header does not name this computer.') };
  const list = (items) => ({ type: 'object', required: ['total', 'offset', 'limit', 'items'], properties: { total: { type: 'integer' }, offset: { type: 'integer' }, limit: { type: 'integer' }, items: { type: 'array', items } } });
  const page = [
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: LIMITS.maxPageSize, default: LIMITS.pageSize } },
    { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
  ];
  const id = { name: 'id', in: 'path', required: true, description: 'The resource ID from a list ("id"), percent-encoded. A native ID or an exact name is accepted too when it matches one resource.', schema: { type: 'string', maxLength: LIMITS.idLength } };
  const depth = { name: 'depth', in: 'query', description: 'How many links away to follow. Default: all.', schema: { type: 'integer', minimum: 1, maximum: LIMITS.maxDepth } };
  const get = (summary, parameters, ok, extra = {}) => ({ get: { summary, parameters, responses: { 200: ok, ...common, ...extra } } });
  const notFound = { 404: error('No resource matches.'), 409: error('More than one resource matches; the candidates are listed.') };
  const paths = {
    '/health': get('Whether the server is up and what it serves.', [], json('Status.', { $ref: '#/components/schemas/Health' })),
    '/v1/summary': get('Counts and highlights of the inventory, and which parts of discovery were read.', [], json('Summary.')),
    '/v1/resources': get('Resources, optionally filtered.', [
      { name: 'search', in: 'query', description: 'Text in the name, type, ID or a tag value.', schema: { type: 'string', maxLength: LIMITS.searchLength } },
      { name: 'kind', in: 'query', description: 'Resource type, its last part, or its label.', schema: { type: 'string' } },
      { name: 'group', in: 'query', description: 'Group name or ID.', schema: { type: 'string' } },
      ...page,
    ], json('A page of resources.', list({ $ref: '#/components/schemas/ResourceRef' }))),
    '/v1/resources/{id}': get('One resource: where it is, its tags, its findings and how many links it has.', [id], json('The resource.'), notFound),
    '/v1/resources/{id}/dependencies': get('What the resource depends on, directly and through other resources.', [id, depth], json('Dependencies, nearest first.'), notFound),
    '/v1/resources/{id}/impact': get('What could be affected if the resource changed, failed or was removed. Potential impact read from configuration, not a prediction.', [id, depth], json('Potential impact.'), notFound),
    '/v1/findings': get('Findings: reported by the cloud provider\'s services, and potential ones read from configuration.', [
      { name: 'severity', in: 'query', schema: { type: 'string', enum: ['high', 'medium', 'low', 'info'] } },
      { name: 'kind', in: 'query', schema: { type: 'string', enum: FINDING_KINDS } },
      { name: 'certainty', in: 'query', schema: { type: 'string', enum: ['reported', 'potential'] } },
      ...page,
    ], json('A page of findings.', list({ type: 'object' }))),
    '/v1/costs': get('Cost for the period discovery read. 404 when the inventory holds no cost: missing cost is never reported as zero.', [], json('Cost analysis.'), { 404: error('The inventory holds no cost.') }),
    '/v1/snapshots': get('Snapshots in the store. 404 when the server was not started with a store.', [], json('Snapshots, oldest first.'), { 404: error('No snapshot store.') }),
    '/v1/openapi.json': get('This document.', [], json('OpenAPI 3.1 document.')),
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'SpartanAtlas local API',
      version,
      description: 'Read-only access to one SpartanAtlas inventory on this computer. GET only. Every request needs the bearer token printed when the server started. Values that look like secrets are replaced in every response.',
      license: { name: 'PolyForm Shield 1.0.0', identifier: 'PolyForm-Shield-1.0.0' },
    },
    servers: [{ url: '/', description: 'This computer' }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', description: `Printed once when the server starts, or taken from ${TOKEN_ENV}.` } },
      schemas: {
        Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } } },
        Health: { type: 'object', required: ['status', 'api'], properties: { status: { type: 'string', const: 'ok' }, api: { type: 'string' }, readOnly: { type: 'boolean', const: true }, resources: { type: 'integer' }, cost: { type: 'boolean' }, snapshots: { type: 'boolean' } } },
        ResourceRef: { type: 'object', required: ['id', 'name', 'type', 'status', 'href'], properties: { id: { type: 'string' }, nativeId: { type: ['string', 'null'] }, name: { type: 'string' }, type: { type: 'string' }, typeLabel: { type: 'string' }, category: { type: ['string', 'null'] }, group: { type: ['string', 'null'] }, account: { type: ['string', 'null'] }, accountName: { type: ['string', 'null'] }, region: { type: ['string', 'null'] }, status: { type: 'string', enum: ['resolved', 'unresolved'] }, href: { type: 'string' } } },
      },
    },
    'x-spartanatlas': { cost: hasCost, snapshots: hasStore },
  };
}

/**
 * Create the API server for one graph. Nothing listens until listen() is called.
 *
 * @param {object} opts
 *   graph          a spartanatlas.graph/v1 graph
 *   token          the bearer token (required; see newToken and tokenFromEnv)
 *   host, port     where listen() binds; default 127.0.0.1 and a free port (0)
 *   allowRemote    must be true for a host that is not loopback
 *   listSnapshots  async () => [{ id, time, resources, label }], or null when there is no store
 *   logger         from createLogger(), or null
 *   version        program version, for /health and the OpenAPI document
 *   limits         overrides of LIMITS, for tests
 * @returns {{ server, listen(): Promise<{host, port, url}>, close(): Promise<void>, handle(req, res) }}
 */
export function createApiServer({ graph, token, host = '127.0.0.1', port = 0, allowRemote = false, listSnapshots = null, logger = null, version = '0.0.0', limits = {} } = {}) {
  if (!graph || !Array.isArray(graph.nodes)) throw new AutomationError('SA_INVENTORY_INVALID', 'serve needs an inventory to read.', { exitCode: 3 });
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) throw new AutomationError('SA_API_TOKEN_WEAK', `The API token must be at least ${MIN_TOKEN_LENGTH} characters.`, { exitCode: 2 });
  const L = { ...LIMITS, ...limits };
  const bind = checkBindHost(host, { allowRemote });
  const expected = digest(token);
  const hostNames = allowedHostNames(bind.host, bind.remote);
  let listeningPort = null;
  const cost = costState(graph);
  const { resources: resolvedCount, childRecords } = resourceCounts(graph);
  const coverage = () => graph.discovery?.sections ?? null;

  const intParam = (q, name, { min, max, fallback }) => {
    if (!q.has(name)) return fallback;
    const raw = q.get(name);
    if (!/^\d{1,9}$/.test(raw)) throw new HttpError(400, 'bad_request', `"${name}" must be a whole number.`);
    const n = Number(raw);
    if (n < min || n > max) throw new HttpError(400, 'bad_request', `"${name}" must be between ${min} and ${max}.`);
    return n;
  };
  const textParam = (q, name, max = L.searchLength) => {
    if (!q.has(name)) return undefined;
    const v = q.get(name);
    if (v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw new HttpError(400, 'bad_request', `"${name}" is too long or has control characters.`);
    return v === '' ? undefined : v;
  };
  const onlyParams = (q, allowed) => {
    for (const k of q.keys()) if (!allowed.includes(k)) throw new HttpError(400, 'bad_request', `Unknown query parameter. Known here: ${allowed.join(', ') || 'none'}.`);
    for (const k of allowed) if (q.getAll(k).length > 1) throw new HttpError(400, 'bad_request', `"${k}" is given more than once.`);
  };
  const paged = (q, items) => {
    const limit = intParam(q, 'limit', { min: 1, max: L.maxPageSize, fallback: L.pageSize });
    const offset = intParam(q, 'offset', { min: 0, max: 100000000, fallback: 0 });
    return { total: items.length, offset, limit, items: items.slice(offset, offset + limit) };
  };
  /** The one resource an ID in the path names. The ID is only ever compared with what the graph holds. */
  const nodeFor = (encoded) => {
    let id;
    try { id = decodeURIComponent(encoded); } catch { throw new HttpError(400, 'bad_request', 'The resource ID is not valid percent-encoding.'); }
    if (id.length === 0 || id.length > L.idLength || /[\u0000-\u001f\u007f]/.test(id)) throw new HttpError(400, 'bad_request', 'The resource ID is empty, too long or has control characters.');
    const hits = findNodes(graph, id);
    if (hits.length === 0) throw new HttpError(404, 'not_found', 'No resource in this inventory matches that ID.');
    if (hits.length > 1) throw new HttpError(409, 'ambiguous', `${hits.length} resources match. Use the "id" of one of them.`, { candidates: hits.slice(0, 20).map((n) => compact(graph, n)) });
    return hits[0];
  };
  const depthOf = (q) => { onlyParams(q, ['depth']); return intParam(q, 'depth', { min: 1, max: L.maxDepth, fallback: Infinity }); };

  const routes = [
    ['/health', [], (q) => {
      onlyParams(q, []);
      return { status: 'ok', api: API_VERSION, version, readOnly: true, resources: resolvedCount, ...(childRecords ? { childRecords } : {}), cost: cost.available, snapshots: Boolean(listSnapshots) };
    }],
    ['/v1/summary', ['v1', 'summary'], (q) => {
      onlyParams(q, []);
      return { summary: summarize(graph), coverage: coverage(), retrievedAt: graph.sources?.[0]?.retrievedAt ?? null };
    }],
    ['/v1/resources', ['v1', 'resources'], (q) => {
      onlyParams(q, ['search', 'kind', 'group', 'limit', 'offset']);
      const hits = searchResources(graph, { text: textParam(q, 'search'), type: textParam(q, 'kind'), group: textParam(q, 'group', 512) });
      return paged(q, hits.map((n) => compact(graph, n)));
    }],
    ['/v1/resources/{id}', ['v1', 'resources', null], (q, [id]) => {
      onlyParams(q, []);
      const n = nodeFor(id);
      const found = (graph.findings ?? []).filter((f) => f.node === n.id);
      return {
        resource: { ...compact(graph, n), tags: n.details?.tags ?? {}, details: n.details ?? {}, evidence: n.evidence ?? [] },
        findings: found,
        links: { outgoing: graph.edges.filter((e) => e.from === n.id).length, incoming: graph.edges.filter((e) => e.to === n.id).length },
      };
    }],
    ['/v1/resources/{id}/dependencies', ['v1', 'resources', null, 'dependencies'], (q, [id]) => {
      const depth = depthOf(q);
      const n = nodeFor(id);
      const needs = dependenciesOf(graph, n.id, { depth });
      return { resource: compact(graph, n), total: needs.length, dependsOn: needs.map((e) => entryOf(graph, e)), note: 'Read from configuration. "basis": "inferred" marks a path with an inferred link or a resource that is not in the inventory.' };
    }],
    ['/v1/resources/{id}/impact', ['v1', 'resources', null, 'impact'], (q, [id]) => {
      const depth = depthOf(q);
      const n = nodeFor(id);
      const impact = blastRadius(graph, n.id, { depth });
      const dependents = dependentsOf(graph, n.id, { depth: 1 });
      return {
        resource: compact(graph, n),
        total: impact.total,
        directDependents: dependents.length,
        direct: impact.direct.map((e) => entryOf(graph, e)),
        indirect: impact.indirect.map((e) => entryOf(graph, e)),
        notInInventory: impact.unresolved.map((e) => entryOf(graph, e)),
        byGroup: impact.byGroup.map(({ nodes, ...g }) => g),
        byAccount: impact.byAccount.map(({ nodes, ...a }) => a),
        confirmed: impact.confirmed,
        inferred: impact.inferred,
        note: 'Potential impact, read from configuration. It is not a prediction: a dependent may have a fallback this inventory does not show.',
      };
    }],
    ['/v1/findings', ['v1', 'findings'], (q) => {
      onlyParams(q, ['severity', 'kind', 'certainty', 'limit', 'offset']);
      const want = (name) => (textParam(q, name) ? lower(textParam(q, name)).split(',').map((s) => s.trim()).filter(Boolean) : null);
      const sev = want('severity'); const kind = want('kind'); const cert = want('certainty');
      const order = ['high', 'medium', 'low', 'info'];
      // A word no finding can have is a mistake in the request: an empty page would read as "no such findings".
      for (const [name, given, known] of [['severity', sev, order], ['kind', kind, FINDING_KINDS], ['certainty', cert, ['reported', 'potential']]]) {
        const unknown = (given ?? []).filter((w) => !known.includes(w));
        if (unknown.length) throw new HttpError(400, 'bad_request', `"${name}" has a value that no finding can have: ${unknown.join(', ')}. Use: ${known.join(', ')}.`);
      }
      const list = (graph.findings ?? [])
        .filter((f) => (!sev || sev.includes(lower(f.severity))) && (!kind || kind.includes(lower(f.kind))) && (!cert || cert.includes(lower(f.certainty))))
        .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)));
      // Which parts discovery read: a part that was not read has no findings here, which is not the same as none.
      return { ...paged(q, list), coverage: coverage(), note: '"reported" comes from the provider\'s own services; "potential" is read from configuration and may be intended.' };
    }],
    ['/v1/costs', ['v1', 'costs'], (q) => {
      onlyParams(q, []);
      if (!cost.available) throw new HttpError(404, 'cost_not_available', `This inventory holds no cost. ${cost.text} Missing cost is not zero cost.`);
      return { state: { status: cost.status, partial: cost.partial, text: cost.text }, costs: analyzeCosts(graph) };
    }],
    ['/v1/snapshots', ['v1', 'snapshots'], async (q) => {
      onlyParams(q, []);
      if (!listSnapshots) throw new HttpError(404, 'no_snapshot_store', 'The server was not started with a snapshot store (--store <folder>).');
      const all = await listSnapshots();
      return { total: all.length, items: all.map((s) => ({ id: s.id ?? null, time: s.time ?? null, resources: s.resources ?? null, label: s.label ?? null })) };
    }],
    ['/v1/openapi.json', ['v1', 'openapi.json'], (q) => {
      onlyParams(q, []);
      return openApiDocument({ version, hasCost: cost.available, hasStore: Boolean(listSnapshots) });
    }],
  ];

  const match = (segments) => {
    if (segments.length === 1 && segments[0] === 'health') return { route: routes[0], params: [] };
    for (const route of routes.slice(1)) {
      const pattern = route[1];
      if (pattern.length !== segments.length) continue;
      const params = [];
      if (pattern.every((p, i) => (p === null ? (params.push(segments[i]), segments[i] !== '') : p === segments[i]))) return { route, params };
    }
    return null;
  };

  const send = (res, status, body, headers = {}) => {
    // Everything that leaves passes through redact(): values that look like secrets are replaced.
    const text = JSON.stringify(redact(body).value);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      ...headers,
    });
    res.end(text);
  };
  const fail = (res, status, code, message, headers, extra) => send(res, status, { error: { code, message, ...(extra ?? {}) } }, headers);

  // Refused requests (4xx) cost nothing to send, so the log takes at most refusedLogged of
  // them per window; the next line written says how many were left out.
  let windowStart = 0; let inWindow = 0; let suppressed = 0;
  const refusedLogAllows = () => {
    const t = Date.now();
    if (t - windowStart >= L.refusedLogWindowMs) { windowStart = t; inWindow = 0; }
    if (inWindow >= L.refusedLogged) { suppressed++; return false; }
    inWindow++;
    return true;
  };
  const takeSuppressed = () => { const n = suppressed; suppressed = 0; return n; };

  async function handle(req, res) {
    const started = Date.now();
    let routeName = 'unmatched';
    const done = (status) => { if (status >= 400 && status < 500 && !refusedLogAllows()) return null; return logDone(status, takeSuppressed(status)); };
    const logDone = (status, notLogged) => logger?.[status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info']('api', 'Request', { method: String(req.method).slice(0, 12), route: routeName, status, durationMs: Date.now() - started, ...(status >= 500 ? { code: 'SA_API_REQUEST_FAILED' } : {}), ...(notLogged ? { refusedNotLogged: notLogged } : {}) });
    const refuse = (status, code, message, headers) => {
      // A refused request may carry a body we will not read: answer and close.
      fail(res, status, code, message, { Connection: 'close', ...headers });
      done(status);
    };
    try {
      const target = req.url ?? '';
      if (target.length > L.urlLength) return refuse(414, 'uri_too_long', `The request target is longer than ${L.urlLength} characters.`);
      if (!target.startsWith('/')) return refuse(400, 'bad_request', 'The request target must be a path.');

      // 1. Host: this computer, on the port we listen on. Stops DNS rebinding.
      // Node keeps the first of two Host headers. A request that carries two is refused:
      // nothing that checks the first may be made to disagree with something that reads the second.
      if (hostHeaderCount(req) > 1) return refuse(400, 'bad_request', 'The request has more than one Host header.');
      const h = parseHostHeader(req.headers.host);
      if (!h || !hostNames.has(h.name) || (h.port ?? 80) !== listeningPort) return refuse(421, 'host_not_allowed', 'The Host header does not name this server. Use the address printed when it started.');

      // 2. Read-only: GET, nothing else. A CORS preflight (OPTIONS) is refused here too.
      if (req.method !== 'GET') return refuse(405, 'method_not_allowed', 'This API is read-only: GET is the only method.', { Allow: 'GET' });

      // 3. The bearer token.
      const auth = /^Bearer ([^\s]+)$/i.exec(typeof req.headers.authorization === 'string' ? req.headers.authorization : '');
      if (!tokenMatches(auth ? auth[1] : '', expected)) return refuse(401, 'unauthorized', 'A valid bearer token is required: send "Authorization: Bearer <token>" with the token printed when the server started.', { 'WWW-Authenticate': 'Bearer realm="spartanatlas"' });

      // 4. A GET has no body.
      if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined) return refuse(413, 'payload_too_large', 'Requests to this API have no body.');

      // 5. The route. The path is split before it is decoded, so an encoded "/" stays inside its segment.
      const cut = target.indexOf('?');
      const path = cut === -1 ? target : target.slice(0, cut);
      const query = new URLSearchParams(cut === -1 ? '' : target.slice(cut + 1));
      if (/[\\\u0000- \u007f]|#/.test(path)) return refuse(400, 'bad_request', 'The path has characters that are not allowed.');
      const segments = path.slice(1).split('/');
      const found = match(segments);
      if (!found) return refuse(404, 'not_found', `No such path. GET /${API_VERSION}/openapi.json lists what there is.`);
      routeName = found.route[0];
      const body = await found.route[2](query, found.params);
      send(res, 200, body);
      done(200);
    } catch (err) {
      if (err instanceof HttpError) {
        fail(res, err.status, err.code, err.message, undefined, err.extra);
        return done(err.status);
      }
      // Never the error text: it could quote inventory content.
      if (!res.headersSent) fail(res, 500, 'internal_error', 'The request could not be answered. See the server log (code SA_API_REQUEST_FAILED).');
      else res.destroy();
      done(500);
    }
  }

  // The two time limits are options of createServer and are checked every checkIntervalMs
  // (Node's default is 30 s, which would let a slow connection stay far past its limit).
  const server = createServer({
    maxHeaderSize: L.headerBytes,
    headersTimeout: L.headersTimeoutMs,
    requestTimeout: L.requestTimeoutMs,
    keepAliveTimeout: L.keepAliveMs,
    connectionsCheckingInterval: L.checkIntervalMs,
  }, (req, res) => { handle(req, res); });
  server.headersTimeout = L.headersTimeoutMs;
  server.requestTimeout = L.requestTimeoutMs;
  server.keepAliveTimeout = L.keepAliveMs;
  server.timeout = L.idleTimeoutMs;
  server.maxConnections = L.connections;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 1000;
  // A malformed request never reaches handle(): answer in the same JSON shape and close.
  server.on('clientError', (err, socket) => {
    if (!socket.writable) return socket.destroy();
    const status = err.code === 'HPE_HEADER_OVERFLOW' ? 431 : err.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? 408 : 400;
    const body = JSON.stringify({ error: { code: status === 431 ? 'headers_too_large' : status === 408 ? 'request_timeout' : 'bad_request', message: 'The request could not be read.' } });
    socket.end(`HTTP/1.1 ${status} ${status === 431 ? 'Request Header Fields Too Large' : status === 408 ? 'Request Timeout' : 'Bad Request'}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  });

  const listen = () => new Promise((resolveListen, reject) => {
    const onError = (err) => reject(new AutomationError('SA_API_LISTEN_FAILED', `serve could not listen on ${bind.host}:${port}: ${err.code === 'EADDRINUSE' ? 'the port is already in use. Choose another with --port, or --port 0 for a free one' : err.code === 'EACCES' ? 'not allowed to use that port. Choose one above 1023' : (err.code ?? err.message)}.`, { exitCode: 1 }));
    server.once('error', onError);
    server.listen({ host: bind.host, port, exclusive: true }, () => {
      server.off('error', onError);
      listeningPort = server.address().port;
      const shown = bind.host.includes(':') ? `[${bind.host}]` : bind.host;
      resolveListen({ host: bind.host, port: listeningPort, remote: bind.remote, url: `http://${shown}:${listeningPort}` });
    });
  });

  let closing = null;
  /** Stop accepting, let requests in flight finish, then close what is still open. */
  const close = () => {
    if (closing) return closing;
    closing = new Promise((resolveClose) => {
      if (!server.listening) return resolveClose();
      const timer = setTimeout(() => server.closeAllConnections(), L.shutdownMs);
      timer.unref();
      server.close(() => { clearTimeout(timer); resolveClose(); });
      server.closeIdleConnections();
    });
    return closing;
  };

  return { server, listen, close, handle };
}
