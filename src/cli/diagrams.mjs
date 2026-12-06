// The atlas diagrams that `render` writes beside the architecture diagrams: one
// interactive page per diagram type (docs/diagrams.md). Everything is read from the
// graph; nothing is fetched and nothing is sent anywhere.

import { jsonErrorPlace } from '../util/json-error.mjs';
import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import { profileOf } from '../providers/registry.mjs';
import { networkModel } from '../report/network-page.mjs';
import { redact } from '../report/facts.mjs';
import { nodeCosts, costKindText, describePeriod } from '../analysis/cost.mjs';
import { compareSnapshots, changeOverlay } from '../analysis/diff.mjs';
import { groupSlug } from '../graph/split.mjs';
import { atlasPage } from '../render/atlas-page.mjs';
import {
  sceneContext, overviewScene, hierarchyScene, accountScene, groupScene, resourceScene, networkScene, identityScene,
  securityScene, dependencyScene, crossBoundaryScene, regionScene, categoryScene, applicationsScene, applicationScene,
} from '../render/atlas-scene.mjs';
import { checkTemplate, DEFAULT_TEMPLATE, TEMPLATE_FORMAT, assignByTag, assignByPattern, checkPattern, applyLayout, layoutDiagramOf } from '../render/atlas-options.mjs';
import { KERNEL, DETAIL_LEVELS } from '../render/atlas-kernel.mjs';

export const DIAGRAM_OPTIONS = {
  compare: { type: 'string' },
  layout: { type: 'string', multiple: true },
  'diagram-template': { type: 'string' },
  'app-tag': { type: 'string' },
  'app-pattern': { type: 'string' },
  detail: { type: 'string' },
  'no-atlas': { type: 'boolean' },
};

export const DIAGRAM_USAGE = `  spartanatlas render <inventory.json> [--detail overview|standard|full] [--compare <earlier.json>] [--layout <file.layout.json>]...
                      [--app-tag <tagName>] [--app-pattern "<regex>"] [--diagram-template <file.json>] [--depth <n>] [--no-atlas]`;

// Hard caps, so one unusual inventory cannot write thousands of pages.
export const PAGE_LIMITS = { accounts: 200, applications: 100, groups: 2000, templateBytes: 262144, iconBytes: 24000, iconsTotalBytes: 1500000 };

const lower = (s) => String(s ?? '').toLowerCase();

/** Read and check `--diagram-template`. Returns the template with defaults filled in; fails with every problem listed. */
export function loadTemplate(path, fail) {
  if (!path) return { ...DEFAULT_TEMPLATE };
  const abs = resolve(path);
  if (!existsSync(abs)) fail(`Diagram template not found: ${path}`);
  if (statSync(abs).size > PAGE_LIMITS.templateBytes) fail(`${path} is too large to be a diagram template.`);
  let value;
  try { value = JSON.parse(readFileSync(abs, 'utf8')); } catch (err) { fail(`${path} is not valid JSON${jsonErrorPlace(err)}.`); }
  const res = checkTemplate(value);
  if (!res.ok) fail(`${path} is not a valid diagram template (${TEMPLATE_FORMAT}):\n  - ${res.errors.join('\n  - ')}`);
  return res.template;
}

/** Read `--layout` files. Returns Map(diagram id -> { text, file }); a file that is not a layout file fails here. */
export function loadLayouts(paths, fail) {
  const out = new Map();
  for (const p of paths ?? []) {
    const abs = resolve(p);
    if (!existsSync(abs)) fail(`Layout file not found: ${p}`);
    if (statSync(abs).size > KERNEL.LIMITS.text) fail(`${p} is too large to be a layout file.`);
    const text = readFileSync(abs, 'utf8');
    const diagram = layoutDiagramOf(text);
    if (!diagram) fail(`${p} is not a SpartanAtlas layout file ("format" must be "${KERNEL.FORMAT}" and it must name its diagram).`);
    out.set(diagram, { text, file: basename(p) });
  }
  return out;
}

/**
 * Read and check every diagram option. `render` calls it before it draws anything,
 * so a mistyped option or a bad file stops the run at once.
 * @returns { template, layouts: Map, depth }
 */
export function readDiagramOptions(values, fail) {
  if (values.detail !== undefined && !DETAIL_LEVELS.includes(values.detail)) fail(`--detail must be one of: ${DETAIL_LEVELS.join(', ')}.`);
  const template = loadTemplate(values['diagram-template'], fail);
  const layouts = loadLayouts(values.layout, fail);
  if (values['app-tag'] !== undefined && values['app-pattern'] !== undefined) fail('Use --app-tag or --app-pattern, not both.');
  if (values['app-tag'] !== undefined && (!values['app-tag'].trim() || values['app-tag'].length > 256)) fail('--app-tag needs the name of a tag (at most 256 characters).');
  if (values['app-pattern'] !== undefined) { const c = checkPattern(values['app-pattern']); if (!c.ok) fail(`--app-pattern: ${c.error}`); }
  if (values.compare !== undefined && !existsSync(resolve(values.compare))) fail(`Inventory to compare with not found: ${values.compare}`);
  let depth = template.depth;
  if (values.depth !== undefined) { depth = Number(values.depth); if (!Number.isInteger(depth) || depth < 1 || depth > 6) fail('--depth must be a whole number from 1 to 6 for the resource diagram.'); }
  return { template, layouts, depth };
}

/**
 * Write the atlas diagrams.
 * @param o.graph         the graph being rendered (already narrowed by --subscription and friends)
 * @param o.fullGraph     the whole inventory's graph (for --resource and --compare)
 * @param o.inventory     parsed inventory
 * @param o.dir, o.prefix where the pages go, and the file-name prefix of this render
 * @param o.backLink      { href, label } back to the index or the diagram
 * @param o.values        parsed command-line options
 * @param o.ctx           { fail, loadGraph, loadInventory, brandUri, generator }
 * @param o.headline, o.facts          Maps from factsFor
 * @param o.detailsHref, o.diagramHref (node) => href from o.dir, or null
 * @param o.groupPages    optional [{ group, slug }] with o.groupDir: one atlas page per group, written beside its architecture diagram
 * @param o.groupDetailsHref (node) => href from o.groupDir
 * @param o.iconFor       (type) => Buffer|null, the official icon when the user has installed the icon set
 * @param o.relationText, o.direction, o.nonTransitive   the dependency rules
 * @returns { cards: [{ href, label, text }], groupHref: Map(group id -> file name), lines: string[] }
 */
export function writeAtlasDiagrams(o) {
  const { graph, fullGraph = o.graph, inventory, dir, prefix = '', backLink, values = {}, ctx } = o;
  const started = performance.now();
  const fail = ctx.fail;
  const { template, layouts, depth } = readDiagramOptions(values, fail);

  const profile = profileOf(graph);
  const terms = profile.terms;
  const lines = [];

  // Changes since an earlier inventory.
  let change = null;
  if (values.compare) {
    const before = { graph: ctx.loadGraph(values.compare), inventory: ctx.loadInventory(values.compare) };
    const overlay = changeOverlay(compareSnapshots({ before, after: { graph: fullGraph, inventory } }));
    const earlier = new Map(before.graph.nodes.map((n) => [n.id, n]));
    const scopes = new Set(graph.groups.map((g) => `${lower(g.account)}/${lower(g.name)}`));
    const narrowed = graph !== fullGraph;
    const removed = overlay.removed.map((id) => earlier.get(id)).filter((n) => n && (!narrowed || scopes.has(`${lower(n.scope?.account)}/${lower(n.scope?.group)}`)));
    const when = before.graph.sources?.[0]?.retrievedAt;
    change = { added: new Set(overlay.added), modified: new Set(overlay.modified), removed, label: `compared with ${basename(values.compare)}${when ? `, read ${String(when).slice(0, 10)}` : ''}` };
    lines.push(`change overlay: ${overlay.added.length} added, ${overlay.modified.length} modified, ${overlay.removed.length} removed since ${basename(values.compare)}${overlay.notCompared.length ? `; ${overlay.notCompared.length} not compared and left unmarked` : ''}`);
  }

  // Official icons, embedded once per type, only when the icon set is installed.
  const iconCache = new Map();
  let iconBytes = 0;
  const icons = (type) => {
    if (!o.iconFor) return null;
    if (iconCache.has(type)) return iconCache.get(type);
    let uri = null;
    const svg = o.iconFor(type);
    if (svg && svg.length <= PAGE_LIMITS.iconBytes && iconBytes + svg.length <= PAGE_LIMITS.iconsTotalBytes) { iconBytes += svg.length; uri = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`; }
    iconCache.set(type, uri);
    return uri;
  };

  const costs = nodeCosts(graph);
  const period = graph.costs ? describePeriod(graph.costs.period) : null;
  const contextFor = (g, hrefs) => sceneContext(g, {
    terms, findingSources: profile.findingSources, privilegedRoles: profile.permissions?.privilegedRoles,
    headline: o.headline, facts: g.nodes.length <= 3000 ? o.facts : new Map(),
    detailsHref: hrefs.details, diagramHref: hrefs.diagram,
    costs: g === graph ? costs : nodeCosts(g), costNote: graph.costs ? `${costKindText(graph.costs.kind).toLowerCase()}${period?.text ? `, ${period.text}` : ''}` : '',
    change, direction: o.direction, nonTransitive: o.nonTransitive, relationText: o.relationText,
    cleanTags: (tags) => redact({ tags }).value.tags,
    generator: ctx.generator, maxNodes: template.limits.maxNodes, perBox: template.limits.perBox,
    detail: values.detail ?? template.detail, overlays: template.overlays, icons,
  });
  const here = contextFor(graph, { details: o.detailsHref, diagram: o.diagramHref });

  const wants = (type) => template.diagrams.includes(type);
  const pages = []; // { file, scene, label, text, group }
  const add = (file, scene, label, text, group) => { if (scene) pages.push({ file: `${prefix}${file}`, scene, label, text, group }); };
  const count = (n, one, many) => `${n} ${n === 1 ? one : (many ?? `${one}s`)}`;
  const accountKeys = [...new Set(graph.groups.map((g) => lower(g.account)).filter(Boolean))].sort();

  if (wants('overview')) add('atlas-overview.html', overviewScene(here), 'Environment overview', `${terms.Containers}, ${terms.accounts} and ${terms.groups} with what each holds.`, 'Environment');
  if (wants('hierarchy') && ((graph.containers ?? []).length || graph.groups.length > 1)) add('atlas-hierarchy.html', hierarchyScene(here), `${terms.Containers} and access`, `The hierarchy, with the role assignments made at each scope.`, 'Environment');
  if (wants('accounts')) {
    const used = new Set();
    for (const key of accountKeys.slice(0, PAGE_LIMITS.accounts)) {
      const name = here.accountNames.get(key) ?? key;
      let slug = groupSlug(name); for (let i = 2; used.has(slug); i++) slug = `${groupSlug(name)}-${i}`;
      used.add(slug);
      add(`atlas-account-${slug}.html`, accountScene(here, key), `${terms.Account}: ${name}`, `Its ${terms.groups} and resources, and what they link to elsewhere.`, terms.Accounts);
    }
    if (accountKeys.length > PAGE_LIMITS.accounts) lines.push(`${terms.account} diagrams: the first ${PAGE_LIMITS.accounts} of ${accountKeys.length} were written; narrow the render to one ${terms.account} for the others`);
  }
  if (wants('network')) add('atlas-network.html', networkScene(here, networkModel(graph)), 'Network architecture', 'Networks, subnets and what is placed in each, with peerings and gateways.', 'Architecture');
  if (wants('identity')) add('atlas-identity.html', identityScene(here), 'Identity and permissions', 'Who holds which role on what.', 'Architecture');
  if (wants('security')) add('atlas-security.html', securityScene(here), 'Security architecture', 'Exposed resources, public addresses, security groups, firewalls and private endpoints.', 'Architecture');
  if (wants('dependency')) add('atlas-dependency.html', dependencyScene(here), 'Infrastructure dependencies', 'What depends on what, told apart by how each link was read.', 'Architecture');
  if (wants('cross-boundary')) add('atlas-cross-boundary.html', crossBoundaryScene(here), `Links across ${terms.accounts} and ${terms.groups}`, 'Only the links that cross a boundary.', 'Architecture');
  if (wants('by-region')) add('atlas-by-region.html', regionScene(here), 'By region', 'Every resource under its region.', 'Organised');
  if (wants('by-category')) add('atlas-by-category.html', categoryScene(here), 'By category', 'Every resource under its category and type.', 'Organised');

  if (wants('applications') && (values['app-tag'] || values['app-pattern'])) {
    const byTag = Boolean(values['app-tag']);
    let assign;
    try { assign = byTag ? assignByTag(graph, values['app-tag'].trim()) : assignByPattern(graph, values['app-pattern']); } catch (err) { fail(`--app-pattern: ${err.message}`); }
    const by = byTag ? `the value of the tag "${values['app-tag'].trim()}"` : 'a pattern on the resource name';
    const noneLabel = byTag ? `No "${values['app-tag'].trim()}" tag` : 'Name does not match the pattern';
    const { scene, apps, unassigned } = applicationsScene(here, assign, { by, noneLabel });
    add('atlas-applications.html', scene, 'Applications', `${count(apps.length, 'application')} by ${byTag ? `tag ${values['app-tag'].trim()}` : 'name pattern'}; ${unassigned} resources in none.`, 'Applications');
    const used = new Set();
    for (const app of apps.slice(0, PAGE_LIMITS.applications)) {
      let slug = groupSlug(app.name); for (let i = 2; used.has(slug); i++) slug = `${groupSlug(app.name)}-${i}`;
      used.add(slug);
      add(`atlas-app-${slug}.html`, applicationScene(here, app, { id: `application-${app.key}`, by }), `Application: ${app.name}`, `${count(app.ids.length, 'resource')} and what they are linked to outside the application.`, 'Applications');
    }
    lines.push(`applications: ${apps.length} by ${byTag ? `tag "${values['app-tag'].trim()}"` : 'name pattern'}, ${unassigned} resources in none${apps.length > PAGE_LIMITS.applications ? `; a page was written for the ${PAGE_LIMITS.applications} largest` : ''}`);
  }

  if (wants('resource') && values.resource) {
    const whole = graph === fullGraph ? here : contextFor(fullGraph, { details: o.detailsHref, diagram: o.diagramHref });
    const want = lower(values.resource);
    const resolved = fullGraph.nodes.filter((n) => n.status === 'resolved');
    const hits = resolved.filter((n) => lower(n.nativeId) === want || lower(n.id) === want);
    const focus = hits[0] ?? resolved.filter((n) => lower(n.name) === want)[0];
    if (focus) {
      const scene = resourceScene(whole, focus.id, { depth });
      scene.id = `resource-${focus.id}`;
      add('atlas-resource.html', scene, `Resource: ${focus.name}`, `This resource and everything within ${count(depth, 'link')} of it.`, 'Environment');
    }
  }

  const nav = pages.map((p) => ({ href: p.file, label: p.label, group: p.group })).slice(0, 120);
  const unused = new Set(layouts.keys());
  const write = (folder, file, scene, extra = {}) => {
    const saved = layouts.get(scene.id);
    if (saved) {
      const res = applyLayout(scene, saved.text, { file: saved.file });
      if (!res.ok) fail(`${saved.file}: ${res.error}`);
      unused.delete(scene.id);
      lines.push(`layout ${saved.file} applied to ${file}: ${count(res.applied, 'position')} kept, ${res.dropped.length} dropped (no longer in the diagram)${res.dropped.length ? `: ${res.dropped.slice(0, 5).join(', ')}${res.dropped.length > 5 ? `, and ${res.dropped.length - 5} more` : ''}` : ''}, ${count(res.added, 'resource')} new since it was saved`);
    }
    writeFileSync(join(folder, file), atlasPage({ scene, file, generator: ctx.generator, iconDataUri: ctx.brandUri(), colours: template.colours, heading: template.title ? `${template.title}: ${scene.title}` : undefined, ...extra }));
  };
  for (const p of pages) write(dir, p.file, p.scene, { backLink, nav });

  // One atlas page per group, beside its architecture diagram.
  const groupHref = new Map();
  if (wants('groups') && o.groupPages?.length) {
    const there = contextFor(graph, { details: o.groupDetailsHref ?? (() => null), diagram: () => null });
    for (const { group, slug, noDiagram } of o.groupPages.slice(0, PAGE_LIMITS.groups)) {
      const file = `${slug}.atlas.html`;
      // A group whose architecture diagram could not be laid out links to its details instead.
      write(o.groupDir, file, groupScene(there, group), { backLink: noDiagram ? { href: `${slug}.details.html`, label: 'Resource details' } : { href: `${slug}.html`, label: 'Architecture diagram' } });
      groupHref.set(group.id, file);
    }
  }
  if (wants('groups') && (o.groupPages?.length ?? 0) > PAGE_LIMITS.groups) lines.push(`${terms.group} views: the first ${PAGE_LIMITS.groups} of ${o.groupPages.length} were written; narrow the render to one ${terms.account} for the others`);
  for (const id of unused) lines.push(`layout ${layouts.get(id).file} was not applied: this render writes no diagram named "${id}"`);

  const ms = Math.round(performance.now() - started);
  lines.unshift(`atlas diagrams: ${pages.length}${groupHref.size ? ` and ${groupHref.size} ${terms.group} views` : ''} written in ${ms} ms (${pages.map((p) => p.file).slice(0, 14).join(', ')}${pages.length > 14 ? ', ...' : ''})`);
  return { cards: pages.map((p) => ({ href: p.file, label: p.label, text: p.text, group: p.group })), groupHref, lines, ms };
}
