// Provider profiles: every word and key that belongs to one cloud provider, so the
// shared code (graph, analysis, export, report, render, cli) carries none of it.
//
// A profile is data plus a few tiny pure functions. Shared code asks it for a term
// ("what is an account called here?"), a label, a hint or an inventory reader, and
// never spells a provider's word itself. docs/development.md ("Adding a provider")
// lists the contract; test/provider-neutral.test.mjs keeps shared code free of
// provider words and checks that every profile has the same shape.
//
// Which profile is used:
//   - a graph, inventory or comparison that names a registered provider: that profile
//   - one that names a provider nobody registered: the generic profile (neutral words)
//   - nothing that names a provider at all (a bare helper call, a file written before
//     providers were named): DEFAULT_PROVIDER, so existing callers keep their wording

import { GENERIC_PROFILE } from './generic-profile.mjs';
import { AZURE_PROFILE } from './azure/profile.mjs';

const PROFILES = new Map([[AZURE_PROFILE.name, AZURE_PROFILE]]);

/** The provider assumed when nothing names one. It is the only adapter that exists. */
export const DEFAULT_PROVIDER = AZURE_PROFILE.name;

/** Names of the providers that have a profile. */
export const providerNames = () => [...PROFILES.keys()];

/** The profile of a provider by name. An unknown name gets the generic profile; no name gets the default provider's. */
export function providerProfile(name) {
  if (name === undefined || name === null || name === '') return PROFILES.get(DEFAULT_PROVIDER);
  return PROFILES.get(String(name).toLowerCase()) ?? GENERIC_PROFILE;
}

/** The profile used when a caller has nothing that names a provider. */
export const defaultProfile = () => PROFILES.get(DEFAULT_PROVIDER);

const INVENTORY_SCHEMA = /^spartanatlas\.([a-z][a-z0-9-]*)-inventory\//;
const SCOPED_ID = /^([a-z][a-z0-9-]*):/;

/** The provider a graph, inventory, comparison or node names, or null. */
export function providerNameOf(thing) {
  if (!thing || typeof thing !== 'object') return null;
  if (typeof thing.provider === 'string' && thing.provider) return thing.provider;
  const fromSource = thing.sources?.find?.((s) => s?.provider)?.provider;
  if (fromSource) return fromSource;
  const node = thing.nodes?.[0];
  if (node?.provider) return node.provider;
  const scoped = SCOPED_ID.exec(String(node?.id ?? thing.groups?.[0]?.id ?? thing.containers?.[0]?.id ?? ''));
  if (scoped) return scoped[1];
  const schema = INVENTORY_SCHEMA.exec(String(thing.schema ?? thing.format ?? ''));
  if (schema) return schema[1];
  if (thing.graph) return providerNameOf(thing.graph);
  if (thing.after?.provider || thing.before?.provider) return thing.after?.provider ?? thing.before?.provider;
  return null;
}

/**
 * The profile for a graph (or an inventory, a comparison result, a node, or a
 * profile itself, which is returned as it is).
 */
export function profileOf(thing) {
  if (thing && typeof thing === 'object' && thing.terms && thing.name && thing.sections) return thing;
  return providerProfile(providerNameOf(thing));
}

/**
 * An inventory file as a validated graph, by the adapter of the provider the
 * inventory names in its `format`. Text that is not an inventory at all goes to the
 * default provider's adapter, which says what is wrong with it.
 */
export function normalizeInventory(text, options) {
  let parsed = null;
  try { parsed = JSON.parse(String(text)); } catch { parsed = null; }
  return profileOf(parsed).inventory.normalize(text, options);
}

/** What is wrong with a parsed inventory, by its provider's own check: [] when it can be read. */
export const inventoryProblems = (inventory) => profileOf(inventory).inventory.check(inventory);

// ---------------------------------------------------------------- accessors
// Small provider-neutral questions that several shared modules ask of a profile.

/** The entry of profile.sections for a key of inventory.sections, or undefined. */
export const sectionOf = (profile, key) => profile.sections.find((s) => s.key === key);

/** Keys of the discovery parts that play a role: 'resources', 'containers', 'reported', 'permissions', 'cost', 'cost-history', 'principals'. */
export const sectionKeys = (profile, role) => profile.sections.filter((s) => s.role === role).map((s) => s.key);

/** The first key with a role, or the role itself when the profile has none (so a lookup simply finds nothing). */
export const sectionKey = (profile, role) => sectionKeys(profile, role)[0] ?? role;

/** The name of whoever reported a finding. A source the profile does not know is shown as the graph names it. */
export function sourceLabel(profile, source, { short = false } = {}) {
  const known = profile.findingSources[source];
  return known ? (short ? known.short : known.label) : source;
}

/** What a container or scope kind is called: "Subscription" for 'account' in one provider, "Account" in another. */
export function kindLabel(profile, kind, { lowerCase = false } = {}) {
  const known = profile.containerKinds[kind];
  return known ? (lowerCase ? known.lower : known.label) : kind;
}

/**
 * How to get a part of discovery that was not requested, as one sentence.
 * `html` wraps the option in <code>. A provider without a switch for the part gets a plain sentence.
 */
export function discoveryHint(profile, key, { html = false } = {}) {
  const option = sectionOf(profile, key)?.option;
  if (!option) return 'It was not part of this discovery run.';
  return `Run discovery with ${html ? `<code>${option}</code>` : option} to include it.`;
}

/**
 * Command-line option names that are another provider-neutral option under a
 * provider's own name: { '<alias>': '<neutral option>' }, from every registered profile.
 */
export function cliAliases() {
  const out = {};
  for (const p of PROFILES.values()) Object.assign(out, p.cli.aliases);
  return out;
}

/** The value of a neutral option (`account`, `group`), whichever name the user typed it under. */
export function optionValue(values, name) {
  if (values[name] !== undefined) return values[name];
  for (const [alias, neutral] of Object.entries(cliAliases())) if (neutral === name && values[alias] !== undefined) return values[alias];
  return undefined;
}

/** The option names that carry a value for a neutral option: the neutral name and its aliases. */
export const optionNames = (name) => [name, ...Object.entries(cliAliases()).filter(([, neutral]) => neutral === name).map(([alias]) => alias)];

/** The part a node plays in a network ('network', 'subnet', 'public-address', 'gateway', 'connectivity', 'connectivity-detail'), or null. */
export const nodeRole = (profile, node) => node?.role ?? profile.network.roles[String(node?.type ?? '').toLowerCase()] ?? null;

/** True when the node plays one of the roles. */
export const hasRole = (profile, node, ...roles) => roles.includes(nodeRole(profile, node));

/** The names of every key of a profile, as sorted dotted paths: two profiles with the same list have the same shape. */
export function profileShape(profile, base = '') {
  const out = [];
  for (const [k, v] of Object.entries(profile)) {
    const path = base ? `${base}.${k}` : k;
    // Maps keyed by a provider's own names (finding sources, resource types) differ by design.
    if (OPEN_MAPS.has(path)) { out.push(`${path}{}`); continue; }
    if (Array.isArray(v)) out.push(`${path}[]`);
    else if (v && typeof v === 'object' && !(v instanceof RegExp)) out.push(...profileShape(v, path));
    else out.push(`${path}:${typeof v === 'function' ? 'function' : 'value'}`);
  }
  return out.sort();
}
const OPEN_MAPS = new Set(['findingSources', 'summaries', 'relationshipText', 'facts.byType', 'facts.headline', 'facts.headlineUnits', 'network.roles', 'drawio.shapes', 'cli.aliases', 'governance.categoryAliases']);
