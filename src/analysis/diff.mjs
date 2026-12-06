// Compare two snapshots of the same estate: what was added, removed or changed
// between an earlier inventory and a later one.
//
// Resources are matched by node ID. Their raw inventory records are compared leaf
// by leaf, after redact(), so a secret value can never appear in a change. Lists
// of named things (NSG rules, subnets, IP configurations) are matched by `name`
// or `id` rather than by position, so one inserted rule is one added rule and
// not a change to every rule after it.

import { redact, flatten, SECRET_MARK } from '../report/facts.mjs';
import { resourceCounts } from '../graph/child-records.mjs';
import { compareCosts } from './cost.mjs';
import { profileOf, defaultProfile, sectionOf, sectionKeys } from '../providers/registry.mjs';

/**
 * Fields that change without anyone changing the resource. They are ignored.
 *   keys      property names, compared in lower case, ignored wherever they appear
 *   prefixes  property names that start with one of these are ignored
 *   under     `key` is ignored only below an ancestor named in `within`
 *
 * What is on the list, and why (docs/snapshots.md has the same list for readers):
 *   bookkeeping the platform rewrites   etag, resourceGuid, systemData, changedTime, timestamp
 *   provisioning                        provisioningState, provisioningTime, lastStatusChange
 *   time last modified or updated       lastModified*, modifiedDate, modifiedTime, modifiedOn, lastUpdatedTime,
 *                                       lastUpdated, updatedAt, updatedOn
 *   moving windows and counters         earliestRestoreDate, lastBackupTime, lastOwnershipUpdateTime,
 *                                       currentUsage, usedBytes, usedCapacity, usageState
 *   instance view status times          `time` below instanceView / statuses
 *
 * Names are matched whole (after lower-casing), never as a part of a longer name, so
 * `keyCreationTime` (a key was rotated) and `expirationDate` are still compared.
 * Creation times (`timeCreated`, `creationTime`, `createdDate`) are compared on purpose:
 * they do not move by themselves, and one that changed under the same resource ID means
 * the resource was deleted and created again. (`systemData.createdAt` goes with systemData.)
 * Tag names are never treated as volatile: a tag called "timestamp" is the user's data.
 */
export const VOLATILE_FIELDS = {
  keys: [
    'etag', 'resourceguid', 'provisioningstate', 'changedtime', 'systemdata', 'laststatuschange', 'lastupdatedtime', 'timestamp',
    'provisioningtime',
    'modifieddate', 'modifiedtime', 'modifiedon', 'lastupdated', 'updatedat', 'updatedon',
    'earliestrestoredate', 'lastbackuptime', 'lastownershipupdatetime',
    'currentusage', 'usedbytes', 'usedcapacity', 'usagestate',
  ],
  prefixes: ['lastmodified'],
  under: [{ within: ['instanceview', 'statuses'], key: 'time' }],
};

export const AREAS = ['network', 'security', 'identity', 'size', 'tags', 'other'];

const lower = (v) => String(v ?? '').toLowerCase();
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The top-level fields of a record whose letter case carries no meaning, by the names the provider gives them.
const caselessFields = (profile) => ['id', 'type', 'location', 'region', profile?.keys?.group, profile?.keys?.accountId, profile?.keys?.account].filter(Boolean).map(lower);

function isVolatile(key, ancestors) {
  // The names directly under a resource's `tags` are chosen by the user.
  if (ancestors.length === 1 && lower(ancestors[0]) === 'tags') return false;
  const k = lower(key);
  if (VOLATILE_FIELDS.keys.includes(k)) return true;
  if (VOLATILE_FIELDS.prefixes.some((p) => k.startsWith(p))) return true;
  return VOLATILE_FIELDS.under.some((u) => u.key === k && ancestors.some((a) => u.within.includes(lower(a))));
}

// Area rules, first match wins. They read the property path in lower case.
const AREA_RULES = [
  ['tags', /^tags(\.|\[|$)/],
  ['identity', /(^|\.)identity(\.|$)/],
  ['size', /(^|\.)sku(\.|$)|vmsize|hardwareprofile|capacity|disksizegb|maxsizebytes|instancecount|numberofworkers|(^|\.)tier$|retentionindays/],
  ['security', /tls|httpsonly|supportshttps|encrypt|purgeprotection|softdelete|publicaccess|publicnetworkaccess|defaultaction|networkacls\.bypass|authentication|password|rbac|accesspolic|firewallrules|adminuser|localauth|sharedkey|ftpsstate|securityprofile|nonsslport|threatintel/],
  ['network', /securityrules|networksecuritygroup|addressprefix|addressspace|subnet|route|peering|ipconfiguration|ipaddress|ipallocation|privateendpoint|privatelink|dnss|dnsconfig|networkinterface|networkprofile|virtualnetwork|frontend|backend|portrange|(^|\.)ports?$|nexthop|gateway|loadbalanc|probe|iprules|networkacls|natrule/],
];

/** Which part of a resource a changed property belongs to. */
export function classifyChange(path) {
  const p = lower(path);
  for (const [area, pattern] of AREA_RULES) if (pattern.test(p)) return area;
  return 'other';
}

// The key that names the elements of a list, when every element has one and
// they are all different: `name` first (short and readable), then `id`.
function listKey(list) {
  if (!list.length || !list.every(isObject)) return null;
  for (const key of ['name', 'id']) {
    const values = list.map((x) => (typeof x[key] === 'string' && x[key] ? lower(x[key]) : null));
    if (values.every((v) => v !== null) && new Set(values).size === values.length) return key;
  }
  return null;
}

const join = (path, key) => (path ? `${path}.${key}` : String(key));
const labelOf = (item, key) => (key === 'id' ? String(item.id).split('/').pop() : String(item[key]));

/**
 * Compare two redacted JSON values. Pushes { path, change, before?, after? } rows.
 * `rawB` / `rawA` are the same values before redaction, walked in step, used only
 * to notice that a secret changed: the row then shows the redaction mark on both
 * sides and `secret: true`, never the values.
 */
function compare(before, after, rawB, rawA, path, ancestors, rows, o) {
  if (before === undefined && after === undefined) return;
  if (before === undefined) { rows.push({ path, change: 'added', after }); return; }
  if (after === undefined) { rows.push({ path, change: 'removed', before }); return; }
  const text = (v) => JSON.stringify(v);

  if (Array.isArray(before) && Array.isArray(after)) {
    const scalar = (list) => list.every((x) => x === null || typeof x !== 'object');
    if (scalar(before) && scalar(after)) {
      // Order alone is not a change.
      const norm = (list) => (Array.isArray(list) ? list.map(text).sort().join('\u0001') : text(list));
      if (norm(before) !== norm(after)) rows.push({ path, change: 'changed', before, after });
      else if (norm(rawB) !== norm(rawA)) rows.push({ path, change: 'changed', before, after, secret: true });
      return;
    }
    const key = listKey(before) && listKey(before) === listKey(after) ? listKey(before)
      : !before.length ? listKey(after) : !after.length ? listKey(before) : null;
    if (key) {
      const index = (list, raw) => new Map(list.map((x, i) => [lower(x[key]), { item: x, raw: Array.isArray(raw) ? raw[i] : undefined }]));
      const b = index(before, rawB); const a = index(after, rawA);
      for (const [k, { item, raw }] of b) {
        const p = `${path}[${labelOf(item, key)}]`;
        if (a.has(k)) compare(item, a.get(k).item, raw, a.get(k).raw, p, ancestors, rows, o);
        else rows.push({ path: p, change: 'removed', before: item });
      }
      for (const [k, { item }] of a) if (!b.has(k)) rows.push({ path: `${path}[${labelOf(item, key)}]`, change: 'added', after: item });
      return;
    }
    for (let i = 0; i < Math.max(before.length, after.length); i++) compare(before[i], after[i], rawB?.[i], rawA?.[i], `${path}[${i}]`, ancestors, rows, o);
    return;
  }

  if (isObject(before) && isObject(after)) {
    if (ancestors.length === 1 && lower(ancestors[0]) === 'tags') {
      // Tag names match without regard to letter case: "Env" and "env" are one tag.
      const byName = (obj) => new Map(Object.keys(obj).map((k) => [lower(k), k]));
      const b = byName(before); const a = byName(after);
      for (const name of new Set([...b.keys(), ...a.keys()])) {
        const kb = b.get(name); const ka = a.get(name);
        compare(kb === undefined ? undefined : before[kb], ka === undefined ? undefined : after[ka], kb === undefined ? undefined : rawB?.[kb], ka === undefined ? undefined : rawA?.[ka], join(path, ka ?? kb), [...ancestors, ka ?? kb], rows, o);
      }
      return;
    }
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const k of keys) {
      if (isVolatile(k, ancestors)) continue;
      compare(before[k], after[k], rawB?.[k], rawA?.[k], join(path, k), [...ancestors, k], rows, o);
    }
    return;
  }

  // A resource's own ID, type, region and the names of the places it lives in match without regard to letter case.
  // (An ID further down, a reference to another resource, is compared as written.)
  if (typeof before === 'string' && typeof after === 'string' && before !== after) {
    const key = lower(ancestors[ancestors.length - 1]);
    const top = ancestors.length === 1 && (o?.caseless ?? []).includes(key);
    const fold = (v) => (top && key === 'location' ? lower(v).replace(/\s+/g, '') : lower(v));
    if (top && fold(before) === fold(after)) return;
  }
  if (before !== after && text(before) !== text(after)) rows.push({ path, change: 'changed', before, after });
  else if (before === SECRET_MARK && text(rawB) !== text(rawA)) rows.push({ path, change: 'changed', before, after, secret: true });
}

// Drop volatile fields from a whole value that was added or removed, so an added
// rule does not carry an etag into the report.
function stripVolatile(value, ancestors = []) {
  if (Array.isArray(value)) return value.map((x) => stripVolatile(x, ancestors));
  if (!isObject(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) if (!isVolatile(k, ancestors)) out[k] = stripVolatile(v, [...ancestors, k]);
  return out;
}

/** A change value as one line of text: scalars as they are, objects as "path: value; ...". */
export function formatValue(value) {
  if (value === undefined) return '';
  if (value === null) return '(null)';
  if (typeof value !== 'object') return String(value);
  return flatten(value).map(([k, v]) => (k ? `${k}: ${v}` : v)).join('; ');
}

/**
 * Compare two raw inventory records of the same resource.
 * `caseless` names the top-level fields whose letter case carries no meaning (the ID, the type, the
 * region and the names of the places a resource lives in): the provider's own list by default.
 * @returns {{ path, change: 'added'|'removed'|'changed', before?, after?, area, secret? }[]}
 *   `secret: true` marks a secret value that changed: both sides show the redaction mark.
 *   `before` / `after` are redacted JSON values: a scalar for a changed leaf, or the
 *   whole object when a named list element or a property block was added or removed
 *   (the key is absent on the side where the value did not exist).
 */
export function compareRecords(before, after, { caseless = caselessFields(defaultProfile()) } = {}) {
  const rows = [];
  compare(redact(before ?? {}).value, redact(after ?? {}).value, before ?? {}, after ?? {}, '', [], rows, { caseless });
  return rows.map((r) => {
    const out = { path: r.path, change: r.change };
    if (r.secret) out.secret = true;
    // The value sits at r.path: what is below `tags` is the user's own naming, also when the whole block appeared or went.
    const at = r.path ? r.path.split('.').map((part) => part.replace(/\[.*$/, '')) : [];
    if ('before' in r) out.before = stripVolatile(r.before, at);
    if ('after' in r) out.after = stripVolatile(r.after, at);
    out.area = classifyChange(r.path);
    return out;
  });
}

// Node id -> the record to compare. Subnets are nodes of their own, so they are
// taken out of their virtual network's record: otherwise one subnet change would
// be reported twice, on the subnet and on the network.
function comparableRecords(graph, inventory) {
  const out = new Map();
  if (!inventory || !Array.isArray(inventory.resources)) return out;
  const byId = new Map(graph.nodes.map((n) => [lower(n.nativeId), n]));
  for (const r of inventory.resources) {
    const node = byId.get(lower(r?.id));
    if (!node) continue;
    const subnets = r.properties?.subnets;
    if (Array.isArray(subnets) && subnets.some((s) => byId.has(lower(s?.id)))) {
      const own = subnets.filter((s) => !byId.has(lower(s?.id)));
      out.set(node.id, { ...r, properties: { ...r.properties, subnets: own } });
      if (!own.length) delete out.get(node.id).properties.subnets;
      for (const s of subnets) {
        const sub = byId.get(lower(s?.id));
        if (sub && !out.has(sub.id)) out.set(sub.id, s);
      }
    } else out.set(node.id, r);
  }
  return out;
}

function scopeOf(snapshot) {
  const scope = snapshot.inventory?.scope ?? snapshot.graph?.sources?.[0]?.scope ?? null;
  // The provider profile knows which fields of a scope name accounts, a container and a group.
  const key = profileOf(snapshot.graph ?? snapshot.inventory).inventory.scopeKey(scope);
  return key && { ...key, ...scopeFilters(scope) };
}

// The type and region filters of a scope, normalized: lower case, regions without
// spaces ("West US 2" and "westus2" are the same place). Empty when there is no filter.
function scopeFilters(scope) {
  const list = (v, norm) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map(norm))].sort() : []);
  return { types: list(scope?.resourceTypes, (x) => lower(x.trim())), locations: list(scope?.locations, (x) => lower(x).replace(/\s+/g, '')) };
}

function describeScopeDifference(before, after, t) {
  const a = scopeOf(before); const b = scopeOf(after);
  if (!a && !b) return null;
  const caution = '"Removed" may only mean "not in scope this time", and "added" may only mean "in scope this time".';
  if (!a || !b) return `Only one of the two inventories records what it covered, so they may not cover the same resources. ${caution}`;
  const parts = [];
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  if (!same(a.accounts, b.accounts)) {
    const gone = a.accounts.filter((s) => !b.accounts.includes(s)).length;
    const came = b.accounts.filter((s) => !a.accounts.includes(s)).length;
    parts.push(`different ${t.accounts} (${a.accounts.length} earlier, ${b.accounts.length} later${gone ? `; ${gone} only in the earlier one` : ''}${came ? `; ${came} only in the later one` : ''})`);
  }
  if (a.container !== b.container) parts.push(`a different starting ${t.container}`);
  if (a.group !== b.group) parts.push(`a different ${t.group} filter (${a.group ?? 'none'} earlier, ${b.group ?? 'none'} later)`);
  if (!same(a.tags, b.tags)) parts.push(`a different tag filter (${a.tags.join(', ') || 'none'} earlier, ${b.tags.join(', ') || 'none'} later)`);
  if (!same(a.types, b.types)) parts.push(`a different resource type filter (${a.types.join(', ') || 'none'} earlier, ${b.types.join(', ') || 'none'} later)`);
  if (!same(a.locations, b.locations)) parts.push(`a different region filter (${a.locations.join(', ') || 'none'} earlier, ${b.locations.join(', ') || 'none'} later)`);
  if (!parts.length) return null;
  return `The two inventories do not cover the same scope: ${parts.join('; ')}. ${caution}`;
}

const permissionKey = (p) => `${lower(p.principal?.id)}|${lower(p.role)}|${lower(p.scope?.id)}`;
const count = (list, key) => {
  const out = {};
  for (const x of list) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
};

const READ = ['ok', 'empty'];

/**
 * How much of the resources in its scope a snapshot read, by the rules of
 * docs/inventory-format.md ("complete and incomplete").
 *
 *   resources  'all' | 'partial'
 *              'partial' when `sections.resources` has a status other than ok/empty: the
 *              read of resources failed part way and the file holds what was read so far.
 *              Only then is a missing resource not evidence that it was removed.
 *   accounts   lower-case IDs of the subscriptions that were not read in full, when the
 *              inventory names them (optional, see below). With names, only resources of
 *              those subscriptions are left out; without, the whole resource list is.
 *   types, locations   the scope's type and region filters, normalized; [] without a filter
 *   scope      { accounts, group, tags }: the accounts, the one group and the tags the read was narrowed to
 *              (lower case; [] / null without that narrowing), or null when the inventory records no scope
 *   containers false when sections.containers was asked for and not read
 *   declared   the inventory's own top-level `complete`: true, false, or null when it has
 *              none (an inventory written by an earlier version: neither complete nor incomplete)
 *   complete   true when resources is 'all'. This is about resources only.
 *
 * The top-level `complete: false` does NOT make resources partial: it is also false
 * when only another section (Advisor, Policy, cost, ...) was denied, and then the
 * resource list was read in full and removals are real.
 *
 * Discovery does not name failed subscriptions today. These optional shapes are read
 * when present, so a tool that does name them gets the narrower result:
 *   sections.resources.failedSubscriptions   ["<id>", ...] or [{ id | subscriptionId, ... }]
 *   sections.resources.subscriptions         { "<id>": { status } } or [{ id | subscriptionId, status }]
 *   scope.subscriptions[]                    entries with a `status` other than ok/empty, or `read: false`
 */
export function readCoverage(snapshot) {
  const inv = snapshot?.inventory;
  const sections = (isObject(inv?.sections) ? inv.sections : snapshot?.graph?.discovery?.sections) ?? {};
  const scope = (isObject(inv?.scope) ? inv.scope : snapshot?.graph?.sources?.[0]?.scope) ?? {};
  const res = isObject(sections.resources) ? sections.resources : {};
  // Which accounts an inventory names as not read is the provider's own shape (see its profile).
  const accounts = profileOf(snapshot?.graph ?? inv).inventory.unreadAccounts(sections, scope);
  const status = typeof res.status === 'string' ? lower(res.status) : null;
  const resources = (status && !READ.includes(status)) || accounts.length ? 'partial' : 'all';
  const con = isObject(sections.containers) && typeof sections.containers.status === 'string' ? lower(sections.containers.status) : null;
  const declared = typeof inv?.complete === 'boolean' ? inv.complete : (typeof snapshot?.graph?.discovery?.complete === 'boolean' ? snapshot.graph.discovery.complete : null);
  // Child records (a node with details.childRecord) are read by a separate, optional part of discovery, table by
  // table. `childTables` is null when that part is absent, else { table: status } from the section that lists tables.
  const detail = Object.values(sections).find((s) => isObject(s) && isObject(s.tables));
  // An inventory that holds such records without saying how it read them (a hand-made one) did read those tables.
  const held = [...new Set((snapshot?.graph?.nodes ?? []).filter((n) => n.details?.childRecord && n.details.detailTable).map((n) => lower(n.details.detailTable)))];
  const childTables = detail ? Object.fromEntries(Object.entries(detail.tables).map(([k, v]) => [lower(k), typeof v?.status === 'string' ? lower(v.status) : null]))
    : held.length ? Object.fromEntries(held.map((t) => [t, 'ok'])) : null;
  // What the read was narrowed to, when the inventory says: accounts, one group, tags (see the provider's scopeKey).
  const narrowed = Object.keys(scope).length ? profileOf(snapshot?.graph ?? inv).inventory.scopeKey(scope) : null;
  return { resources, accounts, ...scopeFilters(scope), scope: narrowed ? { accounts: narrowed.accounts ?? [], group: narrowed.group ?? null, tags: narrowed.tags ?? [] } : null,
    containers: !con || READ.includes(con), declared, complete: resources === 'all', childTables };
}

// Does a scope's type and region filter let this resource in? A child type (a subnet
// of a network) passes with its parent's type.
function insideFilters(coverage, node) {
  const type = lower(node?.type);
  if (coverage.types.length && !coverage.types.some((t) => type === t || type.startsWith(`${t}/`))) return false;
  if (coverage.locations.length && !coverage.locations.includes(lower(node?.scope?.region).replace(/\s+/g, ''))) return false;
  return true;
}

// Would a read narrowed to this scope have held the resource? No when its account is not one of the scope's
// accounts or its group is not the scope's group. Under a tag filter no missing resource can be judged: one
// that was deleted and one that only lost (or never had) the tag look the same.
// (`sameTags`: both snapshots carry the same tag filter. Then such a resource is not "outside the scope":
// it left or joined the filter, which compareSnapshots reports in a category of its own.)
function insideScope(coverage, node, sameTags = false) {
  const s = coverage.scope;
  if (!s) return true;
  const account = lower(node?.scope?.account);
  if (s.accounts.length && account && !s.accounts.includes(account)) return false;
  if (s.group && lower(node?.scope?.group) !== s.group) return false;
  return sameTags || !s.tags.length;
}

// Is what a container holds outside what this snapshot read of resources: outside its scope, in a part it read
// only partly, or under a filter that leaves resources out? `accountOf` gives the container's account ID.
function zoneUnread(coverage, c, accountOf) {
  const s = coverage.scope; const account = accountOf(c);
  if (s?.accounts.length && account && !s.accounts.includes(account)) return true;
  if (s?.group && (c.kind !== 'group' || lower(c.name) !== s.group)) return true;
  if (coverage.resources !== 'all' && (!coverage.accounts.length || coverage.accounts.includes(account))) return true;
  return Boolean(coverage.types.length || coverage.locations.length || s?.tags.length);
}

// Is a container that is missing from this snapshot one the snapshot would not have held anyway? Yes when it is
// outside the snapshot's scope, and when the snapshot knows its containers only from the resources it read
// (`derived`: the hierarchy itself was not listed) and the resources of this one were not all read.
function containerUnread(coverage, c, accountOf, derived) {
  const s = coverage.scope; const account = accountOf(c);
  if (['account', 'group'].includes(c.kind) && s?.accounts.length && account && !s.accounts.includes(account)) return true;
  if (c.kind === 'group' && s?.group && lower(c.name) !== s.group) return true;
  return derived && zoneUnread(coverage, c, accountOf);
}

// Why a resource that is missing from this snapshot says nothing about the resource:
// null when the snapshot would have read it, so its absence is real.
function unreadReason(coverage, node, accountKey, sameTags = false) {
  if (!insideFilters(coverage, node)) return 'outside-filter';
  if (!insideScope(coverage, node, sameTags)) return 'outside-scope';
  // A child record found on the other side only: was its table read on this side at all?
  if (node?.details?.childRecord) {
    if (!coverage.childTables) return 'child-records-not-read';
    if (!READ.includes(coverage.childTables[lower(node.details.detailTable)])) return 'child-records-partly-read';
  }
  if (coverage.resources === 'all') return null;
  if (!coverage.accounts.length) return 'resources-partly-read';
  return coverage.accounts.includes(lower(node?.scope?.account)) ? `${accountKey}-not-read` : null;
}
const couldHaveRead = (coverage, node, sameTags = false) => unreadReason(coverage, node, '', sameTags) === null;

/**
 * The node IDs a diagram should mark, from a compareSnapshots result. A drawing of
 * the later snapshot can colour `added` and `modified`; `removed` nodes exist only
 * in the earlier one. `notCompared` must not be drawn as removed or added.
 * @returns {{ added: string[], removed: string[], modified: string[], notCompared: string[], links: { added: string[], removed: string[] } }}
 */
export function changeOverlay(diff) {
  const ids = (list, pick = (x) => x.id) => [...new Set((list ?? []).map(pick).filter((x) => typeof x === 'string'))].sort(byText);
  return {
    added: ids(diff?.resources?.added),
    removed: ids(diff?.resources?.removed),
    modified: ids(diff?.resources?.modified, (m) => m.node?.id),
    notCompared: ids(diff?.resources?.notCompared, (m) => m.node?.id),
    links: { added: ids(diff?.links?.added), removed: ids(diff?.links?.removed) },
  };
}

/** The five headings of the per-category summary. `size` changes count under `other`. */
export const CATEGORIES = ['network', 'security', 'identity', 'tags', 'other'];

// Tag changes as rows of their own: one per tag name, also when the whole `tags`
// block appeared or went away.
function tagChanges(modified) {
  const out = [];
  for (const m of modified) {
    for (const c of m.changes) {
      if (c.area !== 'tags') continue;
      const row = (name, change, before, after) => {
        const r = { node: m.node, name, change };
        if (before !== undefined) r.before = before;
        if (after !== undefined) r.after = after;
        if (c.secret) r.secret = true;
        out.push(r);
      };
      if (lower(c.path) === 'tags') {
        const b = isObject(c.before) ? c.before : {}; const a = isObject(c.after) ? c.after : {};
        const names = [...new Set([...Object.keys(b), ...Object.keys(a)])];
        if (!names.length) { row('', c.change, c.before, c.after); continue; }
        for (const name of names) row(name, !(name in b) ? 'added' : !(name in a) ? 'removed' : 'changed', b[name], a[name]);
      } else row(c.path.replace(/^tags\.?/i, ''), c.change, c.before, c.after);
    }
  }
  return out;
}

/**
 * @param {{ before: { graph, inventory }, after: { graph, inventory } }} snapshots
 *   `inventory` is the parsed inventory JSON the graph was built from. Without it
 *   resources are still matched, but `modified` stays empty (see `notes`).
 * @returns see docs at the end of this file
 */
export function compareSnapshots({ before, after }) {
  if (!before?.graph || !after?.graph) throw new TypeError('compareSnapshots needs before.graph and after.graph');
  const meta = (s) => ({
    retrievedAt: s.graph.sources?.[0]?.retrievedAt ?? s.inventory?.retrievedAt ?? null,
    path: s.graph.sources?.[0]?.path ?? null,
    ...(({ resources, childRecords }) => ({ resources, ...(childRecords ? { childRecords } : {}) }))(resourceCounts(s.graph)),
    links: s.graph.edges.length,
  });
  const notes = [];
  const profile = profileOf(after.graph);
  const t = profile.terms;

  // ---- Resources ----------------------------------------------------------------
  const resolved = (g) => new Map(g.nodes.filter((n) => n.status === 'resolved').map((n) => [n.id, n]));
  const bNodes = resolved(before.graph); const aNodes = resolved(after.graph);
  const sortNodes = (list) => list.sort((x, y) => byText(lower(x.name), lower(y.name)) || byText(x.id, y.id));
  // A resource missing from a snapshot that read only part of its resources, or whose
  // type or region filter leaves it out, was not read. It is listed as not compared: never as removed
  // from the later snapshot, and never as added since the earlier one.
  const coverage = { before: readCoverage(before), after: readCoverage(after) };
  const onlyAfter = [...aNodes.values()].filter((n) => !bNodes.has(n.id));
  const onlyBefore = [...bNodes.values()].filter((n) => !aNodes.has(n.id));
  // Both sides narrowed to the same tag filter: a resource found on one side only either was deleted (created)
  // or only lost (gained) the tag, and the inventory cannot tell which. Those are neither removed/added nor
  // "not compared": they are `leftFilter` and `joinedFilter`.
  const tagFilter = coverage.before.scope?.tags.length && JSON.stringify(coverage.before.scope.tags) === JSON.stringify(coverage.after.scope?.tags) ? coverage.after.scope.tags : null;
  const sameTags = Boolean(tagFilter);
  const readable = { after: onlyAfter.filter((n) => couldHaveRead(coverage.before, n, sameTags)), before: onlyBefore.filter((n) => couldHaveRead(coverage.after, n, sameTags)) };
  const added = sortNodes(sameTags ? [] : readable.after);
  const removed = sortNodes(sameTags ? [] : readable.before);
  const joinedFilter = sortNodes(sameTags ? readable.after : []);
  const leftFilter = sortNodes(sameTags ? readable.before : []);
  const unread = (list, cov, missingFrom) => sortNodes(list.filter((n) => !couldHaveRead(cov, n, sameTags))).map((node) => ({
    node, missingFrom,
    reason: unreadReason(cov, node, profile.keys.account, sameTags),
  }));
  const notCompared = [...unread(onlyBefore, coverage.after, 'later'), ...unread(onlyAfter, coverage.before, 'earlier')];
  // Links and findings of all of these are left out: they would look removed or resolved without evidence.
  const skipped = new Set([...notCompared.map((x) => x.node.id), ...leftFilter.map((n) => n.id), ...joinedFilter.map((n) => n.id)]);
  if (sameTags && (leftFilter.length || joinedFilter.length)) notes.push(`Both inventories were narrowed to the same tag filter (${tagFilter.join(', ')}). ${leftFilter.length} resource(s) found only in the earlier one no longer match it: deleted, or the tag was removed or changed; the inventory cannot tell which. ${joinedFilter.length} found only in the later one now match it: new, or newly tagged. They are not counted as removed or added, and their links and findings are left out for the same reason.`);
  for (const [side, which, wrong] of [['after', 'later', 'removed'], ['before', 'earlier', 'added']]) {
    const cov = coverage[side];
    const mine = notCompared.filter((x) => x.missingFrom === which);
    const outside = mine.filter((x) => x.reason === 'outside-filter').length;
    const children = mine.filter((x) => String(x.reason).startsWith('child-records-')).length;
    const scoped = mine.filter((x) => x.reason === 'outside-scope').length;
    const n = mine.length - outside - children - scoped;
    const meaning = `not as ${wrong}: they were not read, which does not mean they were ${wrong === 'removed' ? 'deleted' : 'created'}`;
    if (cov.resources !== 'all') {
      const why = cov.accounts.length ? `did not read ${cov.accounts.length} ${t.account}(s) in full (${cov.accounts.join(', ')})` : 'holds only part of the resources: reading them stopped before the end';
      notes.push(`The ${which} inventory ${why}. ${n} resource(s) found only in the other inventory are listed as not compared, ${meaning}. Links and findings of those resources are left out for the same reason.`);
    }
    if (children) notes.push(`The ${which} inventory did not read child and instance records${cov.childTables ? ' in full' : ''}. ${children} such record(s) found only in the other inventory are listed as not compared, ${meaning}.`);
    if (scoped) {
      const s = cov.scope;
      const to = [s.accounts.length && `certain ${t.accounts}`, s.group && `one ${t.group}`, s.tags.length && 'resources with certain tags'].filter(Boolean).join(', ');
      notes.push(`The ${which} inventory was narrowed to ${to}. ${scoped} resource(s) found only in the other inventory ${s.tags.length ? 'are outside that scope, or cannot be told apart from resources that only lost or gained the tag,' : 'are outside that scope'} and are listed as not compared, ${meaning}. Links and findings of those resources are left out for the same reason.`);
    }
    if (outside) notes.push(`The ${which} inventory was narrowed to ${[cov.types.length && 'certain resource types', cov.locations.length && 'certain regions'].filter(Boolean).join(' and ')}. ${outside} resource(s) found only in the other inventory are outside that filter and are listed as not compared, ${meaning}.`);
  }
  const bRecords = comparableRecords(before.graph, before.inventory);
  const aRecords = comparableRecords(after.graph, after.inventory);
  if (!before.inventory || !after.inventory) notes.push('The raw inventory was not supplied for both snapshots, so property changes on existing resources could not be compared.');
  const modified = [];
  let unchanged = 0;
  for (const [id, node] of aNodes) {
    if (!bNodes.has(id)) continue;
    const b = bRecords.get(id); const a = aRecords.get(id);
    const changes = b && a ? compareRecords(b, a, { caseless: caselessFields(profile) }) : [];
    if (changes.length) modified.push({ node, changes, areas: AREAS.filter((area) => changes.some((c) => c.area === area)) });
    else unchanged++;
  }
  modified.sort((x, y) => byText(lower(x.node.name), lower(y.node.name)) || byText(x.node.id, y.node.id));

  // ---- Links --------------------------------------------------------------------
  const allB = new Map(before.graph.nodes.map((n) => [n.id, n]));
  const allA = new Map(after.graph.nodes.map((n) => [n.id, n]));
  const bEdges = new Map(before.graph.edges.map((e) => [e.id, e]));
  const aEdges = new Map(after.graph.edges.map((e) => [e.id, e]));
  const describe = (e, own, other) => ({
    id: e.id, from: e.from, to: e.to, kind: e.kind, derivation: e.derivation, evidence: Array.isArray(e.evidence) ? e.evidence : [],
    fromName: own.get(e.from)?.name ?? e.from, toName: own.get(e.to)?.name ?? e.to,
    fromType: own.get(e.from)?.typeLabel ?? null, toType: own.get(e.to)?.typeLabel ?? null,
    // true when both resources are in both snapshots: only the link itself changed.
    betweenExisting: other.has(e.from) && other.has(e.to),
  });
  const sortLinks = (list) => list.sort((x, y) => byText(lower(x.fromName), lower(y.fromName)) || byText(x.id, y.id));
  const linksAdded = sortLinks([...aEdges.values()].filter((e) => !bEdges.has(e.id)).map((e) => describe(e, allA, allB)));
  const linksRemoved = sortLinks([...bEdges.values()].filter((e) => !aEdges.has(e.id)).map((e) => describe(e, allB, allA)));
  let linksSkipped = 0;
  if (skipped.size) for (const list of [linksAdded, linksRemoved]) for (let i = list.length - 1; i >= 0; i--) if (skipped.has(list[i].from) || skipped.has(list[i].to)) { list.splice(i, 1); linksSkipped++; }

  // ---- Permissions, findings, containers ----------------------------------------
  const diffBy = (b, a, key) => {
    const bk = new Map((b ?? []).map((x) => [key(x), x]));
    const ak = new Map((a ?? []).map((x) => [key(x), x]));
    return { added: [...ak].filter(([k]) => !bk.has(k)).map(([, x]) => x), removed: [...bk].filter(([k]) => !ak.has(k)).map(([, x]) => x) };
  };
  // A part of governance that was not read on both sides cannot be compared: its
  // findings and role assignments would look resolved or removed when they were only
  // not read. Those are left out, with a note saying which and why.
  const readOn = (side, part) => ['ok', 'empty'].includes(side.graph.discovery?.sections?.[part]?.status);
  // The parts that carry findings and role assignments, by the names the provider's discovery gives them.
  const reportedParts = sectionKeys(profile, 'reported');
  const permissionParts = sectionKeys(profile, 'permissions');
  const PARTS = Object.fromEntries([...reportedParts.map((key) => [key, sectionOf(profile, key).label]), ...permissionParts.map((key) => [key, 'role assignments'])]);
  const permissionPart = permissionParts[0];
  const comparable = Object.fromEntries(Object.keys(PARTS).map((part) => [part, readOn(before, part) === readOn(after, part)]));
  for (const part of Object.keys(PARTS)) {
    if (comparable[part]) continue;
    const which = readOn(before, part) ? 'earlier' : 'later';
    notes.push(`Only the ${which} inventory includes ${PARTS[part]}, so ${part === permissionPart ? 'role assignments and findings about them' : 'those findings'} are not compared. They were not read in the other inventory; that does not mean they were resolved or removed.`);
  }
  // A finding belongs to the part its source is read in; a source the profile does not know belongs to the first reported part.
  const partOf = (x) => (profile.findingSources[x.source]?.section ?? (x.certainty === 'reported' ? reportedParts[0] : null));
  const findingComparable = (x) => comparable[partOf(x) ?? (x.kind === 'permission' ? permissionPart : '')] !== false;
  if (comparable[permissionPart] === false) {
    // Links that exist only because of a role assignment are not compared either.
    for (const list of [linksAdded, linksRemoved]) for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'role') list.splice(i, 1);
  }
  const permissions = comparable[permissionPart] !== false ? diffBy(before.graph.permissions, after.graph.permissions, permissionKey) : { added: [], removed: [] };
  const f = diffBy((before.graph.findings ?? []).filter(findingComparable), (after.graph.findings ?? []).filter(findingComparable), (x) => x.id);
  // A finding is compared only when everything it rests on was read on both sides: its resource, the records
  // its evidence names, and, for a finding of SpartanAtlas about a container, the resources in that container.
  const accountOf = (c) => lower(profile.inventory.parseNativeId(c?.nativeId).account);
  const containerOf = new Map([...(before.graph.containers ?? []), ...(after.graph.containers ?? [])].map((c) => [lower(c.nativeId), c]));
  const aboutUnreadZone = (x) => {
    if (x.node || partOf(x) || x.kind === 'permission') return false;
    const c = containerOf.get(lower(x.target));
    return Boolean(c) && (zoneUnread(coverage.before, c, accountOf) || zoneUnread(coverage.after, c, accountOf));
  };
  const read = (x) => !skipped.has(x.node) && !(Array.isArray(x.evidence) ? x.evidence : []).some((e) => skipped.has(e?.record)) && !aboutUnreadZone(x);
  const findingsSkipped = f.added.filter((x) => !read(x)).length + f.removed.filter((x) => !read(x)).length;
  const findings = { added: f.added.filter(read), resolved: f.removed.filter(read) };
  // Containers are compared only when neither side failed to read them.
  const containersRead = coverage.before.containers && coverage.after.containers;
  if (!containersRead) notes.push(`The ${coverage.after.containers ? 'earlier' : 'later'} inventory did not read ${t.hierarchyLower}, so those are not compared. They were not read; that does not mean they were removed.`);
  const c = containersRead ? diffBy(before.graph.containers, after.graph.containers, (x) => x.id) : { added: [], removed: [] };
  // A container found on one side only, which the other side would not have held (outside its scope, or known
  // only from resources it did not read), is not compared: never removed, never added.
  const derives = (side) => !(side.graph.containers ?? []).some((x) => x.evidence?.length);
  const unheld = { before: (x) => containerUnread(coverage.before, x, accountOf, derives(before)), after: (x) => containerUnread(coverage.after, x, accountOf, derives(after)) };
  const containers = {
    added: c.added.filter((x) => !unheld.before(x)),
    removed: c.removed.filter((x) => !unheld.after(x)),
    notCompared: [
      ...c.removed.filter(unheld.after).map((container) => ({ container, missingFrom: 'later' })),
      ...c.added.filter(unheld.before).map((container) => ({ container, missingFrom: 'earlier' })),
    ],
  };
  if (containers.notCompared.length) notes.push(`${containers.notCompared.length} of the ${t.hierarchyLower} found in one inventory only are not compared: the other inventory did not cover them, which does not mean they were removed or created.`);

  const allChanges = modified.flatMap((m) => m.changes);
  const byArea = Object.fromEntries(AREAS.map((area) => [area, allChanges.filter((c) => c.area === area).length]));
  const categoryOf = (area) => (CATEGORIES.includes(area) ? area : 'other');
  const byCategory = Object.fromEntries(CATEGORIES.map((cat) => [cat, {
    changes: allChanges.filter((c) => categoryOf(c.area) === cat).length,
    resources: modified.filter((m) => m.changes.some((c) => categoryOf(c.area) === cat)).length,
  }]));
  const tags = tagChanges(modified);
  const scopeNote = describeScopeDifference(before, after, t);
  // Cost is compared only when both inventories have it for periods of the same
  // length, and only within one currency. Otherwise a note says why it was left out.
  const cost = compareCosts(before.graph, after.graph, { scopeDiffers: Boolean(scopeNote) });
  if (cost) notes.push(...cost.notes);

  return {
    provider: profile.name,
    before: meta(before),
    after: meta(after),
    summary: {
      resources: { added: added.length, removed: removed.length, modified: modified.length, unchanged },
      changes: allChanges.length,
      byArea,
      byCategory,
      tags: { added: tags.filter((t) => t.change === 'added').length, removed: tags.filter((t) => t.change === 'removed').length, changed: tags.filter((t) => t.change === 'changed').length, resources: new Set(tags.map((t) => t.node.id)).size },
      links: { added: linksAdded.length, removed: linksRemoved.length },
      permissions: { added: permissions.added.length, removed: permissions.removed.length },
      findings: {
        added: findings.added.length, resolved: findings.resolved.length,
        addedBySeverity: count(findings.added, (x) => x.severity),
        resolvedBySeverity: count(findings.resolved, (x) => x.severity),
      },
      containers: { added: containers.added.length, removed: containers.removed.length },
      ...(sameTags ? { leftFilter: leftFilter.length, joinedFilter: joinedFilter.length } : {}),
      identical: !added.length && !removed.length && !leftFilter.length && !joinedFilter.length && !modified.length && !linksAdded.length && !linksRemoved.length
        && !permissions.added.length && !permissions.removed.length && !findings.added.length && !findings.resolved.length
        && !containers.added.length && !containers.removed.length && !(cost?.changes.length),
      ...(cost ? { cost: { compared: cost.compared, changed: cost.changes.length } } : {}),
      ...(notCompared.length || linksSkipped || findingsSkipped || containers.notCompared.length ? { notCompared: { resources: notCompared.length, links: linksSkipped, findings: findingsSkipped, containers: containers.notCompared.length } } : {}),
    },
    coverage,
    resources: { added, removed, modified, notCompared, ...(sameTags ? { leftFilter, joinedFilter } : {}) },
    tags,
    links: { added: linksAdded, removed: linksRemoved },
    permissions,
    findings,
    containers,
    ...(cost ? { cost } : {}),
    scopeNote,
    notes,
  };
}

// Result of compareSnapshots:
//   provider        name of the provider profile the wording of the notes came from ('generic' for a provider without one)
//   before, after   { retrievedAt, path, resources, links }
//   summary         { resources: { added, removed, modified, unchanged }, changes, byArea: { network, security, identity, size, tags, other },
//                     byCategory: { network, security, identity, tags, other }, each { changes, resources } (`size` counts under `other`),
//                     tags: { added, removed, changed, resources },
//                     links: { added, removed }, permissions: { added, removed },
//                     findings: { added, resolved, addedBySeverity, resolvedBySeverity }, containers: { added, removed }, identical,
//                     leftFilter, joinedFilter: counts, only when both snapshots carry the same tag filter (see resources),
//                     notCompared: { resources, links, findings, containers } only when something was left out because one side did not read it }
//   coverage        { before, after }: readCoverage() of each snapshot
//   resources       { added: node[], removed: node[], modified: [{ node, changes: [{ path, change, before?, after?, area }], areas }],
//                     notCompared: [{ node, missingFrom: 'later'|'earlier', reason }] }
//                   `node` is the later snapshot's node (the earlier one's for `removed`). Only resolved nodes count as resources.
//                   `notCompared` holds resources found in one snapshot only where the other did not read that part
//                   (reason: 'resources-partly-read' | '<the provider's account key>-not-read' | 'outside-filter' | 'outside-scope'). They are never in added/removed.
//                   `leftFilter`, `joinedFilter` (node[]) exist only when both snapshots carry the same tag filter: resources found
//                   in the earlier (later) one only. Deleted or untagged (new or newly tagged) cannot be told apart, so they are
//                   never in removed/added, and `removed`/`added` are then empty.
//   tags            [{ node, name, change: 'added'|'removed'|'changed', before?, after? }]: tag changes on resources in both snapshots
//   links           { added, removed }: [{ id, from, to, kind, derivation, evidence, fromName, toName, fromType, toType, betweenExisting }]
//                   `evidence` is the edge's own evidence list (source, field, pointer, line, value) from its snapshot
//   permissions     { added, removed }: graph permissions, matched by principal ID + role + scope
//   findings        { added, resolved }: graph findings, matched by ID
//   containers      { added, removed, notCompared: [{ container, missingFrom }] }: graph containers, matched by ID. `notCompared` holds
//                   those the other side would not have held: outside its scope, or known only from resources it did not read
//   cost            only when at least one inventory has cost: see compareCosts in analysis/cost.mjs. `compared: false` means
//                   it was left out (the reason is in `notes`); summary.cost is { compared, changed }
//   scopeNote       null, or a sentence saying the two inventories cover different scopes
//   notes           other things a reader should know (for example, a missing raw inventory)
