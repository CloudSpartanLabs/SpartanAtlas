// Find resources in a graph by text, type, place, tags and findings.
// Every criterion given must match. All text comparisons ignore case.

const lower = (v) => String(v ?? '').toLowerCase().trim();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const listOf = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const lastSegment = (id) => lower(String(id ?? '').split('/').filter(Boolean).pop());

/**
 * Turn command-line tag filters into the `tags` criterion.
 *   parseTagFilter(['env=prod', 'owner'])  ->  { env: 'prod', owner: true }
 * `name=value` needs that value; a bare `name` needs the tag to exist. A string
 * may hold several filters separated by commas.
 */
export function parseTagFilter(input) {
  const out = {};
  for (const raw of listOf(input).flatMap((x) => String(x).split(','))) {
    const text = raw.trim();
    if (!text) continue;
    const eq = text.indexOf('=');
    const name = (eq === -1 ? text : text.slice(0, eq)).trim();
    if (!name) continue;
    out[name] = eq === -1 ? true : text.slice(eq + 1).trim();
  }
  return out;
}

// A type filter matches the provider type ("microsoft.compute/virtualmachines"),
// its last part ("virtualmachines") or the label ("Virtual machine"). When nothing
// matches exactly, it is tried as a substring of the type or the label.
function typeMatcher(graph, wanted) {
  const wants = listOf(wanted).map(lower).filter(Boolean);
  if (!wants.length) return null;
  const exact = (n, w) => lower(n.type) === w || lower(n.typeLabel) === w || lower(n.type).endsWith(`/${w}`);
  const loose = (n, w) => lower(n.type).includes(w) || lower(n.typeLabel).includes(w);
  const useExact = new Map(wants.map((w) => [w, graph.nodes.some((n) => exact(n, w))]));
  return (n) => wants.some((w) => (useExact.get(w) ? exact(n, w) : loose(n, w)));
}

/**
 * @param graph
 * @param {object} criteria all optional:
 *   text         matches name, type label, type, native ID or a tag value (substring)
 *   type         type, last part of the type, or type label; string or list (any of)
 *   category     graph category; string or list
 *   group        resource group name, scoped ID or native ID; string or list
 *   account      account (subscription) ID, name, scoped ID or native ID; string or list
 *   region       string or list
 *   tags         { name: value | true }: every tag listed must match (see parseTagFilter)
 *   status       'resolved' | 'unresolved' (default: both)
 *   hasFindings  true: only resources with a finding; false: only those without
 *   severity     only resources with a finding of this severity; string or list
 * @returns {object[]} matching nodes, sorted by name
 */
export function searchResources(graph, criteria = {}) {
  const { text, type, category, group, account, region, tags, status, hasFindings, severity } = criteria;
  const nodes = graph?.nodes ?? [];
  const checks = [];

  const q = lower(text);
  if (q) {
    checks.push((n) => [n.name, n.typeLabel, n.type, n.nativeId].some((v) => lower(v).includes(q))
      || Object.values(n.details?.tags ?? {}).some((v) => lower(v).includes(q)));
  }

  const byType = typeMatcher({ nodes }, type);
  if (byType) checks.push(byType);

  const categories = listOf(category).map(lower);
  if (categories.length) checks.push((n) => categories.includes(lower(n.category)));

  const groups = listOf(group).map(lower).filter(Boolean);
  if (groups.length) {
    // A name, or an ID whose last part is the name. An ID also pins the account.
    const member = new Map();
    for (const g of graph.groups ?? []) {
      const keys = [lower(g.id), lower(g.id).replace(/^[a-z][a-z0-9-]*:/, '')];
      if (groups.some((w) => keys.includes(w))) for (const m of g.members ?? []) member.set(m, true);
    }
    const names = groups.filter((w) => !w.includes('/'));
    checks.push((n) => member.has(n.id) || names.includes(lower(n.scope?.group)));
  }

  const accounts = listOf(account).map(lower).filter(Boolean);
  if (accounts.length) {
    const ids = new Set();
    for (const w of accounts) {
      ids.add(w.includes('/') ? lastSegment(w) : w);
      for (const c of graph.containers ?? []) {
        if (c.kind === 'account' && [lower(c.name), lower(c.id), lower(c.nativeId)].includes(w)) ids.add(lastSegment(c.nativeId ?? c.id));
      }
    }
    checks.push((n) => ids.has(lower(n.scope?.account)));
  }

  const regions = listOf(region).map(lower);
  if (regions.length) checks.push((n) => regions.includes(lower(n.scope?.region)));

  const wantTags = tags && typeof tags === 'object' ? Object.entries(tags) : [];
  if (wantTags.length) {
    checks.push((n) => {
      const have = new Map(Object.entries(n.details?.tags ?? {}).map(([k, v]) => [lower(k), lower(v)]));
      return wantTags.every(([k, v]) => have.has(lower(k)) && (v === true || have.get(lower(k)) === lower(v)));
    });
  }

  if (status) checks.push((n) => n.status === status);

  const severities = listOf(severity).map(lower);
  if (hasFindings !== undefined || severities.length) {
    const found = new Map(); // node id -> Set of severities
    for (const f of graph.findings ?? []) {
      if (f.node == null) continue;
      if (!found.has(f.node)) found.set(f.node, new Set());
      found.get(f.node).add(lower(f.severity));
    }
    if (hasFindings !== undefined) checks.push((n) => found.has(n.id) === Boolean(hasFindings));
    if (severities.length) checks.push((n) => severities.some((s) => found.get(n.id)?.has(s)));
  }

  return nodes.filter((n) => checks.every((ok) => ok(n)))
    .sort((a, b) => byText(lower(a.name), lower(b.name)) || byText(a.id, b.id));
}
