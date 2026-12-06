// Graph -> Archify "architecture" diagram IR (schema_version 1).
// This is the only module that knows Archify's input format.

import { createHash } from 'node:crypto';
import { profileOf } from '../providers/registry.mjs';
import { withoutChildRecords, notDrawnNote } from '../graph/child-records.mjs';
import { markerTag, markerSentences, markerLegendCard } from './diagram-findings.mjs';

const ARCHIFY_TYPE_BY_CATEGORY = {
  compute: 'backend',
  network: 'cloud',
  security: 'security',
  identity: 'security',
  storage: 'database',
  data: 'database',
  integration: 'messagebus',
  management: 'backend',
  other: 'backend',
};

// Verb phrases read as "<this resource> <verb> <other type> <other name>".
const RELATION = {
  'network-interface': ['uses', 'is used by'],
  subnet: ['connects to', 'hosts'],
  'public-ip': ['uses', 'is used by'],
  'network-security-group': ['is filtered by', 'filters'],
  disk: ['uses', 'is used by'],
  contains: ['contains', 'is contained by'],
  parent: ['is a child resource of', 'has child resource'],
};

const short = (s) => createHash('sha256').update(s).digest('hex').slice(0, 6);

export function componentIds(graph) {
  const ids = new Map();
  for (const n of graph.nodes) {
    const slug = n.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'node';
    ids.set(n.id, `r-${slug}-${short(n.id)}`);
  }
  return ids;
}

// Archify requires a node label to fit its box at an 8px minimum. Azure generates
// long names with GUID or hex suffixes (OS disks, default workspaces). The diagram
// shortens those runs; the passport's Explain text keeps the full name.
const LONG_HEX = /[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}|[0-9a-f]{16,}/gi;
export const LABEL_FIT_CHARS = 36;
const LABEL_CHAR_PX = 6.6; // Archify's estimate per character for an explicitly sized node
const NODE_HEIGHT = 60;
const NODE_HEIGHT_WITH_TAG = 72; // Archify's own height for a node with a sublabel and a tag

/** The node label: the resource name, with long GUID or hex runs cut to 8 characters. */
export function displayLabel(name) {
  if (name.length <= LABEL_FIT_CHARS) return name;
  return name.replace(LONG_HEX, (run) => `${run.slice(0, 8)}…`);
}

/** An explicit node size when the label is still too long for Archify's default box. */
export function labelSize(label) {
  if (label.length <= LABEL_FIT_CHARS) return null;
  return [Math.ceil(label.length * LABEL_CHAR_PX), NODE_HEIGHT];
}

/** Field label shown on an arrow: the source field, without the ARM "properties." prefix. */
export function arrowField(field) {
  return field.replace(/^properties\./, '');
}

/** A shorter arrow label for crowded diagrams: the last two segments, e.g. "subnet.id". The Explain text keeps the full field. */
export function compactArrowField(field) {
  const parts = arrowField(field).split('.');
  return parts.length <= 2 ? parts.join('.') : `…${parts.slice(-2).join('.')}`;
}

function cite(e, sourcePath) {
  return `${e.field} (${sourcePath}${e.line ? ` line ${e.line}` : ''})`;
}

function clamp(text, max = 1200) {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

function explainNode(node, graph, byId, sourcePath, facts = [], suffix = '', profile = profileOf(graph)) {
  const t = profile.terms;
  const parts = [];
  const where = [];
  if (node.scope.group) where.push(`${t.group} ${node.scope.group}`);
  if (node.scope.account) where.push(`${t.account} ${node.scope.account}`);
  if (node.scope.region) where.push(`region ${node.scope.region}${node.details?.regionFrom ? `, from its ${node.details.regionFrom}` : ''}`);
  if (node.status === 'unresolved') {
    parts.push(`${node.typeLabel} ${node.name} is not in this inventory. Its name and type come from the reference below.${where.length ? ` The reference places it in ${where.join(', ')}.` : ''}`);
  } else {
    parts.push(`${node.typeLabel} ${node.name}${where.length ? ` in ${where.join(', ')}` : ''}.`);
    if (facts.length) {
      let line = '';
      for (const [k, v] of facts) {
        const next = `${line}${line ? '; ' : ''}${k}: ${v.length > 120 ? v.slice(0, 119) + '…' : v}`;
        if (next.length > 420) break;
        line = next;
      }
      parts.push(`${line}.`);
    } else {
      const d = node.details ?? {};
      if (d.size) parts.push(`Size ${d.size}.`);
      if (d.privateIp) parts.push(`Private IP ${d.privateIp}.`);
      if (d.addressSpace) parts.push(`Address space ${d.addressSpace}.`);
      if (d.addressPrefix) parts.push(`Address prefix ${d.addressPrefix}.`);
    }
  }
  for (const e of graph.edges) {
    const outgoing = e.from === node.id;
    if (!outgoing && e.to !== node.id) continue;
    const other = byId.get(outgoing ? e.to : e.from);
    // Kinds without their own wording use the normalizer's phrase, read both ways.
    const phrase = profile.relationshipText[e.kind];
    const [fwd, back] = RELATION[e.kind] ?? (phrase ? [phrase, `is the target of (${phrase})`] : [`has a ${e.kind} link to`, `has a ${e.kind} link from`]);
    const verb = outgoing ? fwd : back;
    const how = e.derivation === 'inferred'
      ? `Inferred: ${e.reason} Field ${e.evidence.map((x) => cite(x, sourcePath)).join('; ')}.`
      : `Source: ${e.evidence.map((x) => `${x.field} on ${byId.get(x.record)?.name ?? 'the record'} (${sourcePath}${x.line ? ` line ${x.line}` : ''})`).join('; also ')}.`;
    const flag = other.status === 'unresolved' ? ' (not in inventory)' : '';
    parts.push(`It ${verb} ${other.typeLabel.toLowerCase()} ${other.name}${flag}. ${how}`);
  }
  // Archify allows 1200 characters. Keep whole sentences and say what was left out.
  let text = '';
  for (let k = 0; k < parts.length; k++) {
    const next = (text ? text + ' ' : '') + parts[k];
    if (next.length > 1130 - suffix.length) {
      return clamp(`${text} ${parts.length - k} more statement(s) are in the .graph.json file.${suffix}`.trim());
    }
    text = next;
  }
  return clamp(text + suffix);
}

/**
 * @param graph        validated SpartanAtlas graph
 * @param opts.output  HTML filename (portable relative path) recorded in the IR
 * @param opts.title   diagram title
 * @param opts.iconNote one line describing where icons came from
 * @param opts.facts    optional Map node id -> [[label, text]] key facts (src/report/facts.mjs)
 * @param opts.headline optional Map node id -> short fact shown under the type
 * @param opts.detailsHref optional (node) => same-directory href of the node's details, or null
 * @param opts.compact  shorter arrow labels, for a diagram too wide to read otherwise
 * @param opts.markers  optional Map node id -> security marker (src/render/diagram-findings.mjs).
 *                      Without it, or when it is empty, the output is the same as before markers existed.
 */
export function graphToArchify(whole, { output, title, subtitle, iconNote, facts, headline, detailsHref, compact = false, markers = null, profile: given }) {
  // Child records (a record set, a scale set instance) are parts of a resource: not drawn as boxes.
  const graph = withoutChildRecords(whole);
  const profile = profileOf(given ?? graph);
  const t = profile.terms;
  const ids = componentIds(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const source = graph.sources[0];
  const sourcePath = source?.path ?? 'inventory';

  // A resolved node outside every group of this graph belongs to another resource
  // group's diagram (see src/graph/split.mjs). It is drawn like an outside node.
  const members = new Set(graph.groups.flatMap((g) => g.members));
  const elsewhere = (n) => n.status === 'resolved' && graph.groups.length > 0 && !members.has(n.id);
  const components = graph.nodes.map((n) => {
    const outside = n.status === 'unresolved' || elsewhere(n);
    const marker = n.status === 'resolved' ? markers?.get(n.id) ?? null : null;
    const c = {
      id: ids.get(n.id),
      type: outside ? 'external' : ARCHIFY_TYPE_BY_CATEGORY[n.category] ?? 'backend',
      label: displayLabel(n.name),
      sublabel: n.status === 'unresolved' ? `${n.typeLabel}, not in inventory`
        : elsewhere(n) ? `${n.typeLabel}, other group`
          : headline?.get(n.id) ? `${n.typeLabel} · ${headline.get(n.id)}` : n.typeLabel,
      explanation: explainNode(n, graph, byId, sourcePath, facts?.get(n.id) ?? [],
        (elsewhere(n) ? ` It is drawn in full in the diagram for ${t.group} ${n.scope.group}.` : '')
        + (marker ? ` ${markerSentences(marker, profile).join(' ')}` : ''), profile),
    };
    const size = labelSize(c.label);
    if (size) c.size = size;
    if (n.status === 'unresolved') c.tag = 'unresolved';
    else if (elsewhere(n)) c.tag = n.scope.group.length > 28 ? `${n.scope.group.slice(0, 27)}…` : n.scope.group;
    else if (marker) {
      // The tag states basis and highest severity in words. Archify shows it when
      // zoomed in and in the passport; the pill drawn by injectMarkers is always visible.
      c.tag = markerTag(marker);
      if (c.size) c.size = [c.size[0], NODE_HEIGHT_WITH_TAG];
    }
    // A reported finding also gets Archify's emphasis: a heavier label, not a colour.
    if (marker?.reported) c.emphasis = true;
    const href = n.status === 'resolved' && detailsHref ? detailsHref(n) : null;
    // Two entries, so Archify keeps a plain click for selecting the resource (one
    // entry would turn the whole node into a link). The icon opens the first entry
    // (src/render/viewer.mjs), as do double-click and Ctrl+click.
    if (href) c.drilldowns = [
      { href, label: 'Resource details: key facts, IPs, all properties' },
      { href: href.replace(/#.*$/, ''), label: 'Details of every resource in this diagram' },
    ];
    return c;
  });

  const connections = graph.edges.map((e) => {
    const target = byId.get(e.to);
    const inferred = e.derivation === 'inferred';
    const unresolved = target.status === 'unresolved';
    let label = (compact ? compactArrowField : arrowField)(e.evidence[0].field);
    if (inferred) label = 'inferred from resource ID';
    else if (unresolved) label = `${label} (unresolved)`;
    const c = { from: ids.get(e.from), to: ids.get(e.to), label };
    if (inferred || unresolved) c.variant = 'dashed';
    return c;
  });

  const boundaries = graph.groups
    .map((g) => ({
      kind: 'region',
      label: `${t.Group} ${g.name} (membership only)`,
      wraps: g.members.filter((m) => byId.get(m)?.status === 'resolved').map((m) => ids.get(m)),
    }))
    .filter((b) => b.wraps.length > 0);

  const scope = profile.inventory.scopeParts(source?.scope ?? {});
  const scopeText = [scope.accountId && `${t.account} ${scope.accountId}`, scope.group && `${t.group} ${scope.group}`].filter(Boolean).join(', ');
  const cards = [
    {
      dot: 'emerald',
      title: 'How to read this map',
      items: [
        'Solid arrow: a field on one resource names the other. The label is that field.',
        'Dashed arrow: the link is inferred, or its target is not in the inventory. The label says which.',
        `Shaded area: resources in one ${t.group}. Sharing a group is not a connection.`,
        'Select a resource and choose Explain to see the field and line behind each link.',
        notDrawnNote(whole),
      ].filter(Boolean),
    },
    {
      dot: 'cyan',
      title: 'Where this came from',
      items: [
        `${source?.kind === 'fixture' ? 'Fictional sample' : t.sourceExport}: ${sourcePath}`,
        scopeText ? `Scope: ${scopeText}` : 'Scope: not recorded',
        iconNote,
      ].filter(Boolean),
    },
  ];

  // The legend for the security markers sits between the two standing cards.
  if (markers?.size && graph.nodes.some((n) => n.status === 'resolved' && markers.has(n.id))) cards.splice(1, 0, markerLegendCard(profile));

  const ir = {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: {
      title,
      subtitle,
      locale: 'en',
      output,
      quality_profile: 'showcase',
      feedback_links: false,
      legend: {
        mode: 'auto',
        entries: {
          backend: { label: 'Compute and other' },
          cloud: { label: 'Networking' },
          security: { label: 'Security and identity' },
          database: { label: 'Storage and data' },
          messagebus: { label: 'Integration' },
          external: { label: 'Not in inventory or in another group' },
        },
      },
    },
    layout: { mode: 'auto' },
    components,
    connections,
    cards,
  };
  if (boundaries.length) ir.boundaries = boundaries;
  return { ir, ids };
}
