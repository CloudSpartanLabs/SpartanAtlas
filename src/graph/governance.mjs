// Narrow a graph's `governance` section to a selection of resources.
//
// What applies to a selection is what sits on a selected resource, on a group or
// account that holds one, or on a container above them: a policy assignment, an
// exemption or a lock at a higher scope applies to everything inside it.
// Definitions and role definitions follow the assignments that are kept. Security
// posture and plans are per account and are kept for the accounts of the selection.

const lower = (s) => String(s ?? '').toLowerCase();

/** IDs of a container and of everything above it. */
export function containerChain(graph, id) {
  const byId = new Map((graph.containers ?? []).map((c) => [c.id, c]));
  const out = [];
  for (let c = byId.get(id); c && !out.includes(c.id); c = byId.get(c.parent)) out.push(c.id);
  return out;
}

/**
 * @param graph        the whole graph (its `governance` is read)
 * @param o.selected   Set of selected node ids
 * @param o.kept       Set of node ids still in the narrowed graph (selected plus context)
 * @param o.containers Set of container ids on or above the selection
 * @param o.permissions the narrowed graph's permissions (role definitions follow them)
 */
export function narrowGovernance(graph, { selected, kept = selected, containers, permissions }) {
  const g = graph.governance;
  if (!g) return undefined;
  // A scope that is neither a node nor a container of this graph (the hierarchy was not
  // read) still applies when its ID is a path prefix of a selected resource's ID.
  const selectedIds = [...selected].map(lower);
  const above = (id) => { const prefix = `${lower(id)}/`; return selectedIds.some((s) => s.startsWith(prefix)); };
  const applies = (scope) => scope?.kind === 'root' || (scope?.node != null ? selected.has(scope.node) || above(scope.id) : scope?.container != null ? containers.has(scope.container) : Boolean(scope?.id) && (containers.has(scope.id) || selected.has(scope.id) || above(scope.id)));
  const rescope = (x) => ({ ...x, scope: x.scope ? { ...x.scope, node: kept.has(x.scope.node) ? x.scope.node : null, container: containers.has(x.scope.container) ? x.scope.container : null } : x.scope });
  const accounts = new Set((graph.containers ?? []).filter((c) => c.kind === 'account' && containers.has(c.id)).map((c) => lower(String(c.nativeId ?? '').split('/').pop())));
  const out = {};
  if (g.policies) {
    out.policies = {};
    const p = g.policies;
    if (p.assignments) out.policies.assignments = p.assignments.filter((a) => applies(a.scope)).map(rescope);
    if (p.exemptions) out.policies.exemptions = p.exemptions.filter((x) => applies(x.scope)).map(rescope);
    if (p.definitions) {
      // Without the assignments there is nothing to follow, so the definitions stay as they are.
      const used = out.policies.assignments ? new Set(out.policies.assignments.map((a) => a.definition).filter(Boolean)) : null;
      out.policies.definitions = p.definitions.filter((d) => !used || used.has(d.id)).map(rescope);
    }
  }
  if (g.posture) out.posture = g.posture.filter((s) => accounts.has(lower(s.account)));
  if (g.plans) out.plans = g.plans.filter((s) => accounts.has(lower(s.account)));
  if (g.roles) {
    const used = roleKeysOf(permissions ?? graph.permissions ?? []);
    out.roles = g.roles.filter((r) => used.has(r.id));
  }
  if (g.locks) out.locks = g.locks.filter((l) => applies(l.scope)).map(rescope);
  return out;
}

// The role keys a list of permissions names, kept per list: a graph split into thousands of groups asks for the same list every time.
const ROLE_KEYS = new WeakMap();
function roleKeysOf(permissions) {
  let keys = ROLE_KEYS.get(permissions);
  if (!keys) { keys = new Set(permissions.map((x) => roleKey(x)).filter(Boolean)); ROLE_KEYS.set(permissions, keys); }
  return keys;
}

/** The key of the role definition a permission names: the last segment of its role ID, lower case. */
export function roleKey(permission) {
  const id = permission?.roleId;
  return typeof id === 'string' && id ? lower(id.split('/').filter(Boolean).pop()) : null;
}
