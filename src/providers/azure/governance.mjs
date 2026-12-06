// Azure governance detail (discovery with -GovernanceDetail) as the graph's
// provider-neutral `governance` section, and the neutral category of each finding.
//
// The inventory lists are described in docs/inventory-format.md ("Governance
// detail"). Everything here is read as it was written: a number Azure did not
// return stays null (never 0), a list that was not read is left out (never an
// empty list), and a target that is not in the inventory keeps its ID with
// `node: null` and `container: null`.

import { redactText } from '../../report/facts.mjs';

const lower = (v) => String(v ?? '').toLowerCase();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clean = (v, max = 256) => (typeof v === 'string' && v.trim() ? redactText(v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const idList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).map((x) => clean(x, 1024)) : []);
const lastSegment = (id) => lower(String(id ?? '').split('/').filter(Boolean).pop());

const MG_ID = /^\/providers\/microsoft\.management\/managementgroups\/[^/]+$/i;
/** The kind of scope an Azure ID names (the same answer as normalize.mjs gives for role assignments). */
function scopeKind(id) {
  const text = String(id ?? '');
  if (MG_ID.test(text)) return 'management-group';
  const parts = text.split('/').filter(Boolean);
  if (lower(parts[0]) !== 'subscriptions') return text === '/' ? 'root' : 'other';
  if (parts.length === 2) return 'account';
  if (parts.length === 4 && lower(parts[2]) === 'resourcegroups') return 'group';
  return 'resource';
}

// Azure Advisor's category values and the neutral key each one gets. The portal
// shows HighAvailability as Reliability.
const ADVISOR_CATEGORY = {
  cost: 'cost', security: 'security', highavailability: 'reliability', reliability: 'reliability',
  performance: 'performance', operationalexcellence: 'operational-excellence',
};
/** The neutral category keys, in the order reports list them. */
export const FINDING_CATEGORIES = ['cost', 'security', 'reliability', 'performance', 'operational-excellence'];

/** A category written any way ("HighAvailability", "Operational Excellence", "operational-excellence") as its neutral key, or null. */
export function azureCategoryKey(value) {
  const squashed = lower(value).replace(/[^a-z]/g, '');
  return ADVISOR_CATEGORY[squashed] ?? null;
}

/**
 * Give every finding its neutral `categoryKey` (null when it has none) and, for a
 * policy state, the assignment it belongs to. `category` keeps the text it had.
 *   Advisor            its own category, normalised
 *   Defender for Cloud 'security'
 *   everything else    null
 */
export function annotateAzureFindings(findings, inv) {
  const states = Array.isArray(inv?.governance?.policy) ? inv.governance.policy : [];
  for (const f of findings) {
    f.categoryKey = f.source === 'azure-advisor' ? azureCategoryKey(f.category)
      : f.source === 'defender-for-cloud' ? 'security'
        : null;
    if (f.source === 'azure-policy') {
      const m = /^\/governance\/policy\/(\d+)\//.exec(f.evidence?.[0]?.pointer ?? '');
      const state = m ? states[Number(m[1])] : null;
      if (typeof state?.policyAssignmentId === 'string' && state.policyAssignmentId) f.assignment = lower(state.policyAssignmentId);
    }
  }
  return findings;
}

/**
 * What a role definition allows, for the roles the inventory describes:
 * Map of role definition GUID (lower case) -> { name, custom, wildcard, allowsEverything, counts }.
 * Empty when role definitions were not read. Used by the broad role assignment check.
 */
export function azureRoleFacts(inv) {
  const out = new Map();
  for (const d of Array.isArray(inv?.governance?.roleDefinitions) ? inv.governance.roleDefinitions : []) {
    const key = lower(d?.name) || lastSegment(d?.id);
    if (!key || out.has(key)) continue;
    out.set(key, {
      name: clean(d.roleName),
      custom: bool(d.custom),
      wildcard: bool(d.hasWildcardAction),
      allowsEverything: bool(d.allowsEveryAction),
      counts: { actions: count(d.actionCount), notActions: count(d.notActionCount), dataActions: count(d.dataActionCount), notDataActions: count(d.notDataActionCount) },
    });
  }
  return out;
}

/** The facts of the role a role assignment names (by its roleDefinitionId), or null when the role was not read. */
export function azureRoleFactsFor(facts, roleDefinitionId) {
  return facts.get(lastSegment(roleDefinitionId)) ?? null;
}

/**
 * @param inv   parsed inventory
 * @param ctx   { nodes: Map id -> node, containers: Map id -> container, ev, nodeId: (armId) => scoped id }
 * @returns the graph's `governance` section, or null when the inventory has no governance detail
 */
export function azureGovernance(inv, { nodes, containers, ev, nodeId }) {
  const gov = isObject(inv?.governance) ? inv.governance : {};
  const list = (key) => (Array.isArray(gov[key]) ? gov[key] : null);
  const evidence = (key, i, field) => [ev(['governance', key, i, field], ['governance', key, i], {})];
  const accountName = (id) => containers.get(nodeId(`/subscriptions/${id}`))?.name ?? null;
  /** A scope by its fully qualified ID: the node or container it is, when the inventory has it. */
  const scopeOf = (armId) => {
    const id = nodeId(armId);
    const node = nodes.get(id);
    const container = containers.get(id);
    const kind = scopeKind(armId);
    return {
      id, nativeId: clean(armId, 1024), kind,
      name: container?.name ?? (node?.status === 'resolved' ? node.name : null) ?? (kind === 'root' ? null : clean(String(armId).split('/').filter(Boolean).pop())),
      node: node && node.status === 'resolved' ? node.id : null,
      container: container ? container.id : null,
    };
  };
  const out = {};

  const assignments = list('policyAssignments');
  const definitions = list('policyDefinitions');
  const exemptions = list('policyExemptions');
  if (assignments || definitions || exemptions) out.policies = {};
  if (assignments) {
    out.policies.assignments = assignments.flatMap((a, i) => (typeof a?.id === 'string' && a.id && typeof a.scope === 'string' && a.scope ? [{
      id: nodeId(a.id), nativeId: clean(a.id, 1024), name: clean(a.name) ?? lastSegment(a.id), displayName: clean(a.displayName),
      scope: scopeOf(a.scope),
      definition: typeof a.policyDefinitionId === 'string' && a.policyDefinitionId ? lower(a.policyDefinitionId) : null,
      definitionKind: a.definitionKind === 'initiative' ? 'initiative' : 'policy',
      enforcement: clean(a.enforcementMode),
      enforced: a.enforcementMode == null ? null : lower(a.enforcementMode) === 'default',
      excludedScopes: idList(a.notScopes),
      evidence: evidence('policyAssignments', i, 'id'),
    }] : []));
  }
  if (definitions) {
    out.policies.definitions = definitions.flatMap((d, i) => (typeof d?.id === 'string' && d.id ? [{
      id: lower(d.id), nativeId: clean(d.id, 1024), name: clean(d.name) ?? lastSegment(d.id), displayName: clean(d.displayName),
      kind: d.kind === 'initiative' ? 'initiative' : 'policy',
      origin: clean(d.policyType),
      custom: d.policyType == null ? null : lower(d.policyType) === 'custom',
      scope: typeof d.scope === 'string' && d.scope ? scopeOf(d.scope) : null,
      effect: clean(d.effect),
      effectIsDefault: bool(d.effectIsParameter),
      memberCount: count(d.policyCount),
      evidence: evidence('policyDefinitions', i, 'id'),
    }] : []));
  }
  if (exemptions) {
    out.policies.exemptions = exemptions.flatMap((x, i) => (typeof x?.id === 'string' && x.id && typeof x.scope === 'string' && x.scope ? [{
      id: nodeId(x.id), nativeId: clean(x.id, 1024), name: clean(x.name) ?? lastSegment(x.id), displayName: clean(x.displayName),
      scope: scopeOf(x.scope),
      category: clean(x.exemptionCategory),
      assignment: typeof x.policyAssignmentId === 'string' && x.policyAssignmentId ? lower(x.policyAssignmentId) : null,
      expiresOn: typeof x.expiresOn === 'string' && !Number.isNaN(Date.parse(x.expiresOn)) ? x.expiresOn : null,
      // An end date that is there but cannot be read is not "no end date".
      ...(x.expiresOn != null && x.expiresOn !== '' && (typeof x.expiresOn !== 'string' || Number.isNaN(Date.parse(x.expiresOn))) ? { expiryUnreadable: true } : {}),
      references: idList(x.policyDefinitionReferenceIds),
      evidence: evidence('policyExemptions', i, 'id'),
    }] : []));
  }

  const scores = list('secureScores');
  if (scores) {
    out.posture = scores.flatMap((s, i) => (typeof s?.subscriptionId === 'string' && s.subscriptionId ? [{
      account: s.subscriptionId, accountName: accountName(s.subscriptionId),
      name: clean(s.name) ?? lastSegment(s.id), displayName: clean(s.displayName),
      current: num(s.current), max: num(s.max), percentage: num(s.percentage), weight: num(s.weight),
      evidence: evidence('secureScores', i, 'current'),
    }] : []));
  }

  const plans = list('defenderPlans');
  if (plans) {
    out.plans = plans.flatMap((p, i) => (typeof p?.subscriptionId === 'string' && p.subscriptionId && typeof p.name === 'string' && p.name ? [{
      account: p.subscriptionId, accountName: accountName(p.subscriptionId),
      name: clean(p.name), tier: clean(p.pricingTier), subPlan: clean(p.subPlan),
      // Standard is the paid tier (the plan is on); Free means the plan is off.
      on: p.pricingTier == null ? null : lower(p.pricingTier) === 'standard',
      evidence: evidence('defenderPlans', i, 'pricingTier'),
    }] : []));
  }

  const roles = list('roleDefinitions');
  if (roles) {
    const seen = new Set();
    out.roles = roles.flatMap((d, i) => {
      const key = lower(d?.name) || lastSegment(d?.id);
      if (!key || seen.has(key)) return [];
      seen.add(key);
      const role = {
        id: key, nativeId: clean(d.id, 1024), name: clean(d.roleName) ?? key,
        origin: clean(d.type), custom: bool(d.custom),
        counts: { actions: count(d.actionCount), notActions: count(d.notActionCount), dataActions: count(d.dataActionCount), notDataActions: count(d.notDataActionCount) },
        wildcard: bool(d.hasWildcardAction), allowsEverything: bool(d.allowsEveryAction),
        evidence: evidence('roleDefinitions', i, 'name'),
      };
      // Listed only for a small role; all four lists are then present.
      if (Array.isArray(d.actions)) for (const k of ['actions', 'notActions', 'dataActions', 'notDataActions']) role[k] = idList(d[k]);
      return [role];
    });
  }

  const locks = list('locks');
  if (locks) {
    out.locks = locks.flatMap((l, i) => (typeof l?.id === 'string' && l.id && typeof l.scope === 'string' && l.scope ? [{
      id: nodeId(l.id), nativeId: clean(l.id, 1024), name: clean(l.name) ?? lastSegment(l.id),
      account: typeof l.subscriptionId === 'string' ? l.subscriptionId : null,
      scope: scopeOf(l.scope),
      level: clean(l.level),
      // CanNotDelete stops deletion; ReadOnly also stops changes.
      prevents: lower(l.level) === 'readonly' ? 'change-and-delete' : lower(l.level) === 'cannotdelete' ? 'delete' : null,
      evidence: evidence('locks', i, 'id'),
    }] : []));
  }

  return Object.keys(out).length ? out : null;
}
