// The optional local REST API (`spartanatlas serve`): what it refuses matters as much
// as what it answers. Every test talks to a real server on 127.0.0.1 with a free
// port, using fictional data only. Nothing here contacts another computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { dependenciesOf, blastRadius } from '../src/analysis/trace.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';
import { createLogger } from '../src/automation/log.mjs';
import { serveBanner } from '../src/cli/automation.mjs';
import { LIMITS, MIN_TOKEN_LENGTH, TOKEN_ENV, checkBindHost, createApiServer, isLoopbackHost, newToken, openApiDocument, parseHostHeader, tokenFromEnv, tokenMatches } from '../src/server/api.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const GOV = join(ROOT, 'examples', 'azure-governance', 'inventory.json');
const VM_SUBNET = join(ROOT, 'examples', 'azure-vm-subnet', 'inventory.json');
const graphOf = (path) => normalizeAzureInventory(readFileSync(path, 'utf8'), { sourcePath: 'inventory.json' });
const G = graphOf(GOV);
const TOKEN = newToken();

/** Start a server for a test and stop it afterwards. */
async function start(t, opts = {}) {
  const logger = createLogger({ stream: null });
  const api = createApiServer({ graph: G, token: TOKEN, logger, version: '9.9.9', ...opts });
  const at = await api.listen();
  t.after(() => api.close());
  return { api, at, logger, port: at.port };
}

/** One request, exactly as given: no header is added except Host (which a test can replace or drop). */
function call(port, path, { method = 'GET', token = TOKEN, headers = {}, host, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...(host === null ? {} : { Host: host ?? `127.0.0.1:${port}` }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers };
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: h, setHost: false, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* checked by the caller */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
/** Raw bytes on a socket, for requests an HTTP client would refuse to send. */
function raw(port, text) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.on('connect', () => socket.write(text));
    socket.on('data', (c) => { data += c; });
    socket.on('end', () => resolve(data));
    socket.on('close', () => resolve(data));
    socket.on('error', reject);
    socket.setTimeout(8000, () => { socket.destroy(); resolve(data); });
  });
}
const enc = encodeURIComponent;

test('api: listens on 127.0.0.1 by default and refuses any other address unless remote access is asked for', async (t) => {
  const { api, at } = await start(t);
  assert.equal(api.server.address().address, '127.0.0.1');
  assert.equal(at.host, '127.0.0.1');
  assert.equal(at.remote, false);
  assert.match(at.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  for (const host of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.5', 'example.com', 'my-laptop', '127.0.0.1.evil.example', '']) {
    assert.throws(() => checkBindHost(host), (err) => err.code === 'SA_API_HOST_REFUSED' && err.exitCode === 2, host);
    assert.throws(() => createApiServer({ graph: G, token: TOKEN, host }), (err) => err.code === 'SA_API_HOST_REFUSED', host);
    assert.equal(isLoopbackHost(host), false, host);
  }
  for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', '127.8.9.10', 'LOCALHOST']) {
    assert.equal(isLoopbackHost(host), true, host);
    assert.equal(checkBindHost(host).remote, false);
  }
  assert.deepEqual(checkBindHost('localhost'), { host: '127.0.0.1', remote: false });
  assert.deepEqual(checkBindHost('0.0.0.0', { allowRemote: true }), { host: '0.0.0.0', remote: true });
  assert.throws(() => checkBindHost('bad host;rm', { allowRemote: true }), (err) => err.code === 'SA_API_HOST_REFUSED');
});

test('api: every path needs the bearer token', async (t) => {
  const { port } = await start(t);
  const paths = ['/health', '/v1/summary', '/v1/resources', '/v1/findings', '/v1/costs', '/v1/snapshots', '/v1/openapi.json', `/v1/resources/${enc(G.nodes[0].id)}`, '/nope'];
  for (const path of paths) {
    const none = await call(port, path, { token: null });
    assert.equal(none.status, 401, path);
    assert.equal(none.headers['www-authenticate'], 'Bearer realm="spartanatlas"');
    assert.equal(none.json.error.code, 'unauthorized');
    assert.ok(!none.text.includes(G.nodes[0].name), 'no inventory content without the token');
  }
  const wrong = [newToken(), TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase(), '', ' ', 'x'.repeat(5000)];
  for (const token of wrong) {
    const r = await call(port, '/v1/summary', { token: null, headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 401, `token of ${token.length} characters`);
  }
  // Other ways of presenting it are not accepted: only "Authorization: Bearer <token>".
  for (const headers of [{ Authorization: TOKEN }, { Authorization: `Basic ${Buffer.from(`user:${TOKEN}`).toString('base64')}` }, { Authorization: `Token ${TOKEN}` }, { 'X-Api-Key': TOKEN }, { Cookie: `token=${TOKEN}` }]) {
    assert.equal((await call(port, '/health', { token: null, headers })).status, 401, JSON.stringify(Object.keys(headers)));
  }
  assert.equal((await call(port, `/health?token=${TOKEN}`, { token: null })).status, 401);
  assert.equal((await call(port, `/health?access_token=${TOKEN}`, { token: null })).status, 401);
  const ok = await call(port, '/health');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { status: 'ok', api: 'v1', version: '9.9.9', readOnly: true, resources: G.nodes.filter((n) => n.status === 'resolved').length, cost: true, snapshots: false });
  assert.equal((await call(port, '/health', { token: null, headers: { Authorization: `bearer ${TOKEN}` } })).status, 200, 'the scheme name is case-insensitive');

  // The comparison is on hashes, in constant time, whatever the length.
  const digest = (await import('node:crypto')).createHash('sha256').update(TOKEN).digest();
  assert.equal(tokenMatches(TOKEN, digest), true);
  for (const bad of ['', 'x', TOKEN.slice(1), null, undefined, 42, 'y'.repeat(10000)]) assert.equal(tokenMatches(bad, digest), false);
  assert.ok(newToken().length >= 43 && newToken() !== newToken());
  assert.throws(() => createApiServer({ graph: G, token: 'short' }), (err) => err.code === 'SA_API_TOKEN_WEAK');
  assert.equal(tokenFromEnv({}), null);
  assert.equal(tokenFromEnv({ [TOKEN_ENV]: TOKEN }), TOKEN);
  for (const weak of ['hunter2', 'a'.repeat(MIN_TOKEN_LENGTH - 1), `${'a'.repeat(40)} b`, `${'a'.repeat(40)}\n`]) {
    assert.throws(() => tokenFromEnv({ [TOKEN_ENV]: weak }), (err) => err.code === 'SA_API_TOKEN_WEAK' && !err.message.includes(weak.trim() || 'x'.repeat(99)));
  }
});

test('api: the Host header must name this computer and port (DNS rebinding)', async (t) => {
  const { port } = await start(t);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
    assert.equal((await call(port, '/health', { host })).status, 200, host);
  }
  for (const host of [`evil.example:${port}`, 'evil.example', `127.0.0.1.evil.example:${port}`, `localhost.evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', 'localhost', `192.168.1.10:${port}`, `0.0.0.0:${port}`, `127.0.0.1:${port}@evil.example`, `evil.example#127.0.0.1:${port}`, `127.0.0.1:${port}, evil.example`]) {
    const r = await call(port, '/v1/summary', { host });
    assert.equal(r.status, 421, host);
    assert.equal(r.json.error.code, 'host_not_allowed');
    assert.ok(!r.text.includes('Atlas Outfitters'), 'no inventory content for a foreign Host');
  }
  // The Host check comes before the token check: a page on another site learns nothing about the token.
  assert.equal((await call(port, '/health', { host: 'evil.example', token: null })).status, 421);
  // No Host at all (HTTP/1.0).
  const old = await raw(port, `GET /health HTTP/1.0\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`);
  assert.match(old, /^HTTP\/1\.1 421 /);
  assert.deepEqual(parseHostHeader('LocalHost:8080'), { name: 'localhost', port: 8080 });
  assert.deepEqual(parseHostHeader('[::1]:9'), { name: '::1', port: 9 });
  for (const bad of ['', 'a b', 'host:port', 'host:999999', 'a/b', 'a@b', undefined, 'x'.repeat(300)]) assert.equal(parseHostHeader(bad), null, String(bad).slice(0, 20));
});

test('api: read-only. GET is the only method, a body is refused, and no CORS header is ever sent', async (t) => {
  const { port } = await start(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE']) {
    const r = await call(port, '/v1/resources', { method });
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.allow, 'GET');
    if (method !== 'HEAD') assert.equal(r.json.error.code, 'method_not_allowed');
  }
  // A browser's preflight gets no permission: nothing that starts with Access-Control.
  const preflight = await call(port, '/v1/resources', { method: 'OPTIONS', token: null, headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
  assert.equal(preflight.status, 405);
  const withOrigin = await call(port, '/v1/summary', { headers: { Origin: 'https://evil.example' } });
  for (const r of [preflight, withOrigin, await call(port, '/health', { token: null }), await call(port, '/nope')]) {
    assert.deepEqual(Object.keys(r.headers).filter((h) => h.startsWith('access-control')), []);
    assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  }
  const body = await call(port, '/v1/summary', { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' }, body: '{}' });
  assert.equal(body.status, 413);
  assert.equal(body.json.error.code, 'payload_too_large');
  const chunked = await call(port, '/v1/summary', { headers: { 'Transfer-Encoding': 'chunked' }, body: 'x' });
  assert.equal(chunked.status, 413);
});

test('api: request limits', async (t) => {
  const { port, api } = await start(t);
  const long = await call(port, `/v1/resources?search=${'a'.repeat(LIMITS.urlLength)}`);
  assert.equal(long.status, 414);
  assert.equal(long.json.error.code, 'uri_too_long');
  // More header bytes than the server reads: refused before any handler runs.
  const big = await raw(port, `GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${TOKEN}\r\nX-Padding: ${'a'.repeat(LIMITS.headerBytes * 2)}\r\n\r\n`);
  assert.match(big, /^HTTP\/1\.1 431 /);
  assert.match(big, /"code":"headers_too_large"/);
  const garbage = await raw(port, 'NOT HTTP AT ALL\r\n\r\n');
  assert.match(garbage, /^HTTP\/1\.1 400 /);
  assert.equal(api.server.headersTimeout, LIMITS.headersTimeoutMs);
  assert.equal(api.server.requestTimeout, LIMITS.requestTimeoutMs);
  assert.equal(api.server.maxConnections, LIMITS.connections);
  assert.ok(api.server.timeout > 0 && api.server.keepAliveTimeout > 0);
  // Query parameters are checked: unknown names, repeats and out-of-range numbers are errors, not guesses.
  for (const q of ['?limit=0', '?limit=1001', '?limit=abc', '?limit=-1', '?offset=-1', '?limit=1e3', '?frobnicate=1', '?search=a&search=b', `?search=${'a'.repeat(LIMITS.searchLength + 1)}`, '?search=%00']) {
    const r = await call(port, `/v1/resources${q}`);
    assert.equal(r.status, 400, q);
    assert.equal(r.json.error.code, 'bad_request');
  }
  assert.equal((await call(port, '/health?x=1')).status, 400);
  assert.equal((await call(port, `/v1/resources/${enc(G.nodes[0].id)}/impact?depth=0`)).status, 400);
});

test('api: a resource ID is only ever a name to look up; traversal attempts find nothing', async (t) => {
  const { port } = await start(t);
  const attempts = [
    '/v1/resources/..%2F..%2F..%2Fetc%2Fpasswd', '/v1/resources/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/v1/resources/....%2F%2F....%2F%2Fetc%2Fpasswd',
    '/v1/resources/..%5C..%5Cwindows%5Cwin.ini', '/v1/resources/%2Fetc%2Fpasswd', '/v1/resources/file%3A%2F%2F%2Fetc%2Fpasswd',
    '/v1/resources/..%2F..%2Fpackage.json', '/v1/resources/..%2F..%2Fpackage.json/dependencies', '/v1/resources/%252e%252e%252fetc%252fpasswd',
    '/v1/resources/../../etc/passwd', '/v1/../../etc/passwd', '/../../../etc/passwd', '/v1/resources/..', '/v1/resources//', '/v1//resources',
    '/package.json', '/bin/spartanatlas.mjs', '/examples/azure-governance/inventory.json', '/v1/resources/%00', '/v1/resources/a%00b', '/v1/resources/%zz',
    '/v1/resources/%E0%A4%A', '/v1/resources/..\\..\\etc\\passwd', `/v1/resources/${'a'.repeat(LIMITS.idLength + 1)}`, '/v1/resources/%0d%0aX-Injected:%201',
    '/v1/snapshots/..%2F..%2Fetc%2Fpasswd', '/v1/openapi.json/..%2F..%2Fpackage.json', '/v1/resources/__proto__', '/v1/resources/constructor/impact',
  ];
  for (const path of attempts) {
    const text = await raw(port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
    const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1]);
    assert.ok(status === 404 || status === 400, `${path} -> ${status}`);
    assert.ok(!/root:|"name":\s*"spartanatlas"|#!\/usr\/bin\/env|X-Injected: 1\r\n/.test(text), `${path} returned no file content and injected no header`);
    assert.match(text, /"error":\{"code":"(not_found|bad_request)"/);
  }
  // The real ID, percent-encoded as a list gives it, works; so do a native ID and an exact name.
  const node = G.nodes.find((n) => n.status === 'resolved');
  const byId = await call(port, `/v1/resources/${enc(node.id)}`);
  assert.equal(byId.status, 200);
  assert.equal(byId.json.resource.id, node.id);
  assert.equal(byId.json.resource.href, `/v1/resources/${enc(node.id)}`);
  assert.equal((await call(port, byId.json.resource.href)).status, 200);
  assert.equal((await call(port, `/v1/resources/${enc(node.nativeId)}`)).json.resource.id, node.id);
  // More than one match is not guessed.
  const many = await call(port, '/v1/resources/vm');
  assert.equal(many.status, 409);
  assert.equal(many.json.error.code, 'ambiguous');
  assert.ok(many.json.error.candidates.length >= 2);
});

test('api: resources, dependencies, impact, findings and summary agree with the analysis functions', async (t) => {
  const { port } = await start(t);
  const resolved = G.nodes.filter((n) => n.status === 'resolved');
  const all = await call(port, '/v1/resources?limit=1000');
  assert.equal(all.status, 200);
  assert.equal(all.json.total, G.nodes.length);
  assert.deepEqual(all.json.items.map((i) => i.id).sort(), G.nodes.map((n) => n.id).sort());
  assert.deepEqual(Object.keys(all.json.items[0]), ['id', 'nativeId', 'name', 'type', 'typeLabel', 'category', 'group', 'account', 'accountName', 'region', 'status', 'href']);
  const page = await call(port, '/v1/resources?limit=5&offset=3');
  assert.deepEqual([page.json.total, page.json.offset, page.json.limit, page.json.items.length], [G.nodes.length, 3, 5, 5]);
  assert.deepEqual(page.json.items.map((i) => i.id), all.json.items.slice(3, 8).map((i) => i.id));
  const vms = await call(port, '/v1/resources?kind=virtualmachines');
  assert.deepEqual(vms.json.items.map((i) => i.type), resolved.filter((n) => n.type === 'microsoft.compute/virtualmachines').map(() => 'microsoft.compute/virtualmachines'));
  const group = resolved.find((n) => n.scope?.group).scope.group;
  const inGroup = await call(port, `/v1/resources?group=${enc(group)}&search=${enc('a')}`);
  assert.ok(inGroup.json.total >= 1 && inGroup.json.items.every((i) => i.group === group));
  assert.equal((await call(port, '/v1/resources?search=no-such-thing-anywhere')).json.total, 0);

  // A resource with something on both sides.
  const node = resolved.map((n) => ({ n, needs: dependenciesOf(G, n.id).length, impact: blastRadius(G, n.id).total })).sort((a, b) => Math.min(b.needs, b.impact) - Math.min(a.needs, a.impact))[0].n;
  const deps = await call(port, `/v1/resources/${enc(node.id)}/dependencies`);
  const expected = dependenciesOf(G, node.id);
  assert.equal(deps.status, 200);
  assert.equal(deps.json.total, expected.length);
  assert.deepEqual(deps.json.dependsOn.map((e) => [e.resource.id, e.hops, e.basis]), expected.map((e) => [e.node.id, e.hops, e.basis]));
  const one = await call(port, `/v1/resources/${enc(node.id)}/dependencies?depth=1`);
  assert.equal(one.json.total, dependenciesOf(G, node.id, { depth: 1 }).length);
  const impact = await call(port, `/v1/resources/${enc(node.id)}/impact`);
  const radius = blastRadius(G, node.id);
  assert.deepEqual([impact.json.total, impact.json.direct.length, impact.json.indirect.length, impact.json.confirmed, impact.json.inferred], [radius.total, radius.direct.length, radius.indirect.length, radius.confirmed, radius.inferred]);
  assert.match(impact.json.note, /Potential impact, read from configuration\. It is not a prediction/);

  const findings = await call(port, '/v1/findings?limit=1000');
  assert.equal(findings.json.total, G.findings.length);
  assert.ok(findings.json.coverage.advisor, 'coverage says which parts were read');
  const high = await call(port, '/v1/findings?severity=high');
  assert.equal(high.json.total, G.findings.filter((f) => f.severity === 'high').length);
  assert.ok(high.json.items.every((f) => f.severity === 'high'));
  const potential = await call(port, '/v1/findings?certainty=potential&kind=exposure');
  assert.equal(potential.json.total, G.findings.filter((f) => f.certainty === 'potential' && f.kind === 'exposure').length);

  const summary = await call(port, '/v1/summary');
  assert.equal(summary.json.summary.resources.resolved, resolved.length);
  assert.equal(summary.json.summary.links.total, G.edges.length);
  const detail = await call(port, `/v1/resources/${enc(node.id)}`);
  assert.equal(detail.json.findings.length, G.findings.filter((f) => f.node === node.id).length);
  assert.equal(detail.json.links.outgoing, G.edges.filter((e) => e.from === node.id).length);
});

test('api: cost and snapshots are offered only when present; missing is said, never shown as zero', async (t) => {
  const { port } = await start(t);
  const cost = await call(port, '/v1/costs');
  assert.equal(cost.status, 200);
  assert.equal(cost.json.state.status, 'ok');
  assert.ok(cost.json.costs.totals.length >= 1);
  const noStore = await call(port, '/v1/snapshots');
  assert.equal(noStore.status, 404);
  assert.equal(noStore.json.error.code, 'no_snapshot_store');

  const bare = await start(t, { graph: graphOf(VM_SUBNET), listSnapshots: async () => [{ id: '20261114T000000Z-883c666d', time: '2026-11-14T00:00:00Z', resources: 46, label: 'weekly', inventoryPath: '/home/someone/history/inventories/x.json', sha256: 'abc' }] });
  const noCost = await call(bare.port, '/v1/costs');
  assert.equal(noCost.status, 404);
  assert.equal(noCost.json.error.code, 'cost_not_available');
  assert.match(noCost.json.error.message, /holds no cost.*Missing cost is not zero cost\./);
  assert.equal((await call(bare.port, '/health')).json.cost, false);
  const snaps = await call(bare.port, '/v1/snapshots');
  assert.deepEqual(snaps.json, { total: 1, items: [{ id: '20261114T000000Z-883c666d', time: '2026-11-14T00:00:00Z', resources: 46, label: 'weekly' }] });
  assert.ok(!snaps.text.includes('/home/someone'), 'no path of this computer in a response');
});

test('api: values that look like secrets are replaced in every response', async (t) => {
  const graph = structuredClone(G);
  const node = graph.nodes.find((n) => n.status === 'resolved' && graph.findings.some((f) => f.node === n.id));
  const secrets = ['Sup3rSecretValue-0001', 'abc123def456ghi789jkl==', 'hunter2secret', 'abcdefghijklmnopqrstuvwxyz0123456789'];
  node.details = { ...node.details, tags: { ...(node.details?.tags ?? {}), dbPassword: secrets[0], note: `DefaultEndpointsProtocol=https;AccountName=contoso;AccountKey=${secrets[1]}` }, adminCredentials: { value: secrets[0] } };
  graph.findings.find((f) => f.node === node.id).detail = `Connect with https://admin:${secrets[2]}@db.contoso.example/`;
  graph.findings.push({ id: 'test:finding', node: node.id, source: 'test', kind: 'security', severity: 'high', certainty: 'reported', title: 'Fictional', detail: `Authorization: Bearer ${secrets[3]}` });
  const { port } = await start(t, { graph });
  const responses = [
    await call(port, `/v1/resources/${enc(node.id)}`), await call(port, '/v1/findings?limit=1000'), await call(port, '/v1/resources?limit=1000'),
    await call(port, '/v1/summary'), await call(port, `/v1/resources/${enc(node.id)}/impact`), await call(port, `/v1/resources/${enc(node.id)}/dependencies`),
  ];
  for (const r of responses) {
    assert.equal(r.status, 200);
    for (const s of secrets) assert.ok(!r.text.includes(s), `a response still shows ${s.slice(0, 6)}…`);
  }
  assert.equal(responses[0].json.resource.tags.dbPassword, SECRET_MARK);
  assert.equal(responses[0].json.resource.tags.note, SECRET_MARK);
  assert.ok(responses[1].text.includes(SECRET_MARK));
  // Ordinary values are untouched.
  assert.equal(responses[0].json.resource.name, node.name);
});

test('api: the OpenAPI document describes exactly what the server answers', async (t) => {
  const { port } = await start(t);
  const r = await call(port, '/v1/openapi.json');
  assert.equal(r.status, 200);
  const doc = r.json;
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.version, '9.9.9');
  assert.deepEqual(Object.keys(doc.paths), ['/health', '/v1/summary', '/v1/resources', '/v1/resources/{id}', '/v1/resources/{id}/dependencies', '/v1/resources/{id}/impact', '/v1/findings', '/v1/costs', '/v1/snapshots', '/v1/openapi.json']);
  for (const [path, item] of Object.entries(doc.paths)) {
    assert.deepEqual(Object.keys(item), ['get'], `${path} is GET only`);
    assert.ok(item.get.summary && item.get.responses['200'] && item.get.responses['401'] && item.get.responses['421'], path);
    if (path.includes('{id}')) assert.ok(item.get.parameters.some((p) => p.name === 'id' && p.in === 'path' && p.required), path);
  }
  assert.deepEqual(doc.security, [{ bearerAuth: [] }]);
  assert.deepEqual(doc.components.securitySchemes.bearerAuth.type, 'http');
  assert.equal(doc.components.securitySchemes.bearerAuth.scheme, 'bearer');
  assert.deepEqual(doc.paths['/v1/resources'].get.parameters.map((p) => p.name), ['search', 'kind', 'group', 'limit', 'offset']);
  assert.deepEqual(doc['x-spartanatlas'], { cost: true, snapshots: false });
  assert.ok(!JSON.stringify(doc).includes(TOKEN));
  assert.deepEqual(openApiDocument({ version: '9.9.9', hasCost: true, hasStore: false }), doc);
  // Every documented path that needs no ID answers 200 or says why it is not there.
  for (const path of Object.keys(doc.paths).filter((p) => !p.includes('{'))) {
    const status = (await call(port, path)).status;
    assert.ok(status === 200 || (path === '/v1/snapshots' && status === 404), `${path} -> ${status}`);
  }
});

test('api: the request log names the route, never the resource, the query or the token', async (t) => {
  const { port, logger } = await start(t);
  const node = G.nodes.find((n) => n.status === 'resolved');
  await call(port, `/v1/resources/${enc(node.id)}/impact?depth=2`);
  await call(port, '/v1/resources?search=vm-web');
  await call(port, '/health', { token: 'wrong-token-wrong-token-wrong-token-1234' });
  await call(port, '/nope');
  const text = JSON.stringify(logger.entries);
  assert.deepEqual(logger.entries.map((e) => [e.level, e.data.route, e.data.status]), [['info', '/v1/resources/{id}/impact', 200], ['info', '/v1/resources', 200], ['warn', 'unmatched', 401], ['warn', 'unmatched', 404]]);
  for (const leaked of [node.id, node.name, 'vm-web', TOKEN, 'wrong-token', 'depth']) assert.ok(!text.includes(leaked), leaked);
  for (const e of logger.entries) assert.deepEqual(Object.keys(e.data), ['method', 'route', 'status', 'durationMs']);
});

test('api: shutdown lets a request finish, then nothing listens', async (t) => {
  const { api, port } = await start(t);
  // A request that has begun (its first line has arrived) when the server is told to stop.
  const socket = connect(port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  let answer = '';
  socket.on('data', (c) => { answer += c; });
  const ended = new Promise((resolve) => socket.once('close', resolve));
  socket.write(`GET /v1/summary HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const closed = api.close();
  socket.write(`Authorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
  await ended;
  assert.match(answer, /^HTTP\/1\.1 200 OK/);
  assert.match(answer, /"resolved":\d+/);
  await closed;
  assert.equal(api.server.listening, false);
  await assert.rejects(call(port, '/health'), (err) => err.code === 'ECONNREFUSED');
  await api.close(); // closing twice is harmless
});

test('serve: the command prints the address and token once, answers, and stops cleanly on a signal', { timeout: 60_000 }, async () => {
  const refused = spawnSync(process.execPath, [BIN, 'serve', GOV, '--host', '0.0.0.0'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /serve listens on this computer only \(127\.0\.0\.1\)[\s\S]*--allow-remote[\s\S]*\[SA_API_HOST_REFUSED\]/);
  const weak = spawnSync(process.execPath, [BIN, 'serve', GOV], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, [TOKEN_ENV]: 'hunter2' } });
  assert.equal(weak.status, 2);
  assert.match(weak.stderr, /\[SA_API_TOKEN_WEAK\]/);
  assert.ok(!weak.stderr.includes('hunter2'));
  assert.equal(spawnSync(process.execPath, [BIN, 'serve'], { encoding: 'utf8', timeout: 30_000 }).status, 2);
  assert.equal(spawnSync(process.execPath, [BIN, 'serve', GOV, '--port', '70000'], { encoding: 'utf8', timeout: 30_000 }).status, 2);

  const env = { ...process.env };
  delete env[TOKEN_ENV];
  const child = spawn(process.execPath, [BIN, 'serve', GOV, '--port', '0', '--log-format', 'json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  try {
    const deadline = Date.now() + 30_000;
    while (!/what there is:/.test(err) && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 50));
    const port = Number(/http:\/\/127\.0\.0\.1:(\d+)/.exec(err)?.[1]);
    const token = /token: (\S+)/.exec(err)?.[1];
    assert.ok(port > 0 && token && token.length >= 43, err);
    assert.equal(err.split(token).length - 1, 1, 'the token is printed once');
    assert.match(err, /read-only, GET only/);
    assert.ok(!/WARNING/.test(err), 'no remote warning on 127.0.0.1');
    assert.equal((await call(port, '/health', { token })).json.status, 'ok');
    assert.equal((await call(port, '/health', { token: TOKEN })).status, 401);
    child.kill('SIGTERM');
    const end = await exited;
    const log = out.trim().split('\n').map((l) => JSON.parse(l));
    if (process.platform === 'win32') {
      // Windows has no signals: kill() ends the process at once and no handler runs, so the clean
      // stop (which Ctrl+C and Ctrl+Break give in a terminal) cannot be asked for from here.
      assert.deepEqual(end, { code: null, signal: 'SIGTERM' });
      assert.deepEqual(log.map((e) => e.message), ['Listening', 'Request', 'Request']);
    } else {
      assert.deepEqual(end, { code: 0, signal: null });
      assert.deepEqual(log.map((e) => e.message), ['Listening', 'Request', 'Request', 'Stopping', 'Stopped']);
    }
    assert.deepEqual([log[0].data.host, log[0].data.remote], ['127.0.0.1', false]);
    assert.ok(!out.includes(token), 'the token is never in the log');
    await assert.rejects(call(port, '/health', { token }), (e) => e.code === 'ECONNREFUSED');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

test('serve: with --allow-remote the start message warns that the connection is not encrypted', () => {
  // The remote mode is checked without listening on a network address: tests bind 127.0.0.1 only.
  const local = serveBanner({ url: 'http://127.0.0.1:8080', token: TOKEN, fromEnv: false, remote: false });
  assert.ok(local.includes(`token: ${TOKEN}`) && !/WARNING/.test(local));
  const fromEnv = serveBanner({ url: 'http://127.0.0.1:8080', token: TOKEN, fromEnv: true, remote: false });
  assert.ok(!fromEnv.includes(TOKEN), 'a token given in the environment is not printed');
  assert.match(fromEnv, /taken from SPARTANATLAS_API_TOKEN \(not shown\)/);
  const remote = serveBanner({ url: 'http://192.0.2.10:8080', token: TOKEN, fromEnv: false, remote: true });
  assert.match(remote, /WARNING: --allow-remote\. Other computers that can reach this address can connect\./);
  assert.match(remote, /plain HTTP: the token and everything the API returns can be read/);
});

// ---- Security review, round 1 -----------------------------------------------------------

test('api (F3): a slow connection is closed at its time limit, and slow connections do not keep the API from others', { timeout: 30_000 }, async (t) => {
  // Shorter limits than the defaults so the test is quick; the checking interval is the real one.
  const { port } = await start(t, { limits: { headersTimeoutMs: 600, requestTimeoutMs: 1200, connections: 8 } });
  assert.equal(LIMITS.checkIntervalMs, 1000, 'limits are checked every second, not every 30 s');
  const slow = (trickle) => new Promise((resolve) => {
    const began = Date.now();
    const socket = connect(port, '127.0.0.1');
    let data = ''; let timer = null;
    socket.on('connect', () => {
      socket.write(`GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
      if (trickle) timer = setInterval(() => { if (socket.writable) socket.write('X-Slow: 1\r\n'); }, 100);
    });
    socket.on('data', (c) => { data += c; });
    socket.on('error', () => {});
    socket.on('close', () => { clearInterval(timer); resolve({ ms: Date.now() - began, data }); });
  });
  // Headers that stop arriving, and headers that keep arriving a line at a time.
  const [idle, trickled] = await Promise.all([slow(false), slow(true)]);
  for (const c of [idle, trickled]) assert.ok(c.ms < 600 + LIMITS.checkIntervalMs + 1500, `closed after ${c.ms} ms`);
  assert.match(trickled.data, /^HTTP\/1\.1 408 /);
  assert.doesNotMatch(idle.data + trickled.data, /"status":"ok"/);

  // Every connection slot taken by slow connections: once they are cut off, a correct request is answered.
  const held = Promise.all(Array.from({ length: 8 }, () => slow(true)));
  await new Promise((resolve) => setTimeout(resolve, 150));
  await held;
  const after = await call(port, '/health');
  assert.equal(after.status, 200);
});

test('api (F3): the time limits and the connection cap are set on the server', async (t) => {
  const { api } = await start(t);
  assert.deepEqual([api.server.headersTimeout, api.server.requestTimeout, api.server.keepAliveTimeout, api.server.maxConnections],
    [LIMITS.headersTimeoutMs, LIMITS.requestTimeoutMs, LIMITS.keepAliveMs, LIMITS.connections]);
  assert.ok(LIMITS.headersTimeoutMs <= LIMITS.requestTimeoutMs && LIMITS.connections > 0 && LIMITS.connections <= 256);
});

test('api (F4): refused requests are counted, not all logged, and the log kept in memory is bounded', async (t) => {
  const { port, logger } = await start(t, { limits: { refusedLogged: 5, refusedLogWindowMs: 60_000 } });
  for (let i = 0; i < 40; i++) assert.equal((await call(port, '/health', { token: null })).status, 401);
  const refused = logger.entries.filter((e) => e.data?.status === 401);
  assert.equal(refused.length, 5, 'five refused requests logged in the window, not forty');
  // The next line that is written says how many were left out.
  assert.equal((await call(port, '/health')).status, 200);
  const last = logger.entries.at(-1);
  assert.deepEqual([last.data.status, last.data.refusedNotLogged], [200, 35]);
  assert.equal((await call(port, '/health')).status, 200);
  assert.equal(logger.entries.at(-1).data.refusedNotLogged, undefined, 'the count is reported once');
});

test('api (F18): a request with two Host headers is refused, whichever comes first', async (t) => {
  const { port } = await start(t);
  const two = (first, second) => raw(port, `GET /health HTTP/1.1\r\nHost: ${first}\r\nHost: ${second}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
  for (const answer of [await two(`127.0.0.1:${port}`, 'evil.example'), await two('evil.example', `127.0.0.1:${port}`), await two(`127.0.0.1:${port}`, `127.0.0.1:${port}`)]) {
    assert.match(answer, /^HTTP\/1\.1 4(00|21) /);
    assert.doesNotMatch(answer, /"status":"ok"/);
  }
  assert.match(await two(`127.0.0.1:${port}`, 'evil.example'), /^HTTP\/1\.1 400 [\s\S]*more than one Host header/);
  assert.match(await raw(port, `GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 200 /);
});
