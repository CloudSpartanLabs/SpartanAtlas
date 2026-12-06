// Security markers on the architecture diagrams.
//
// A resource gets a marker when the graph carries one of these findings for it:
//   reported   a security finding an Azure service reported (Defender for Cloud),
//              or an exposure finding with certainty 'reported'
//   potential  an exposure finding SpartanAtlas read from configuration
//
// The two are told apart by shape and text, never by colour alone: a solid pill
// with a filled triangle for reported, a dashed pill with a hollow triangle for
// potential. The letter is the highest severity. Wording rule (src/report/pages.mjs):
// a potential finding is never presented as a confirmed risk.

import { defaultProfile, sourceLabel } from '../providers/registry.mjs';

const SEVERITIES = ['high', 'medium', 'low', 'info'];
const SEVERITY_LETTER = { high: 'H', medium: 'M', low: 'L', info: 'I' };
const SEVERITY_WORD = { high: 'high', medium: 'medium', low: 'low', info: 'informational' };
// Who reported a finding, in the short form the profile gives for tight places.
const sourceName = (source, profile) => (source === 'spartanatlas' ? 'SpartanAtlas' : sourceLabel(profile, source, { short: true }));

export const REPORTED_GLYPH = '▲';
export const POTENTIAL_GLYPH = '△';
/** The exact sentence shown wherever a potential marker is explained. */
export const POTENTIAL_WORDING = 'potential exposure: read from configuration, not a confirmed risk';
export const LEGEND_TITLE = 'Security markers on this map';
export const LIST_TITLE = 'Exposure on this diagram';
export const MARKER_LIST_ID = 'spartanatlas-exposure';
export const MARKER_STYLE_ID = 'spartanatlas-marker-style';

const basisOf = (f) => {
  if (f.certainty === 'reported' && (f.kind === 'security' || f.kind === 'exposure')) return 'reported';
  if (f.certainty === 'potential' && f.kind === 'exposure') return 'potential';
  return null;
};
const worst = (a, b) => (SEVERITIES.indexOf(a) <= SEVERITIES.indexOf(b) ? a : b);

/**
 * Markers for a graph: Map node id -> { reported?, potential? }, each
 * { severity, findings: [{ title, severity, source }] } with the highest severity first.
 * Only resolved nodes of this graph are marked. Empty when the graph has no such findings.
 */
export function diagramMarkers(graph) {
  const markers = new Map();
  const resolved = new Set(graph.nodes.filter((n) => n.status === 'resolved').map((n) => n.id));
  for (const f of graph.findings ?? []) {
    const basis = basisOf(f);
    if (!basis || f.node == null || !resolved.has(f.node) || !SEVERITIES.includes(f.severity)) continue;
    if (!markers.has(f.node)) markers.set(f.node, {});
    const m = markers.get(f.node);
    if (!m[basis]) m[basis] = { severity: f.severity, findings: [] };
    m[basis].severity = worst(m[basis].severity, f.severity);
    m[basis].findings.push({ title: String(f.title), severity: f.severity, source: f.source });
  }
  for (const m of markers.values()) {
    for (const part of [m.reported, m.potential]) {
      part?.findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.title.localeCompare(b.title));
    }
  }
  return markers;
}

/** The short text under a marked resource. Kept short: long node text makes Archify reject a layout. */
export function markerTag(marker) {
  if (marker.reported && marker.potential) return `${REPORTED_GLYPH} ${marker.reported.severity} · ${POTENTIAL_GLYPH} ${marker.potential.severity}`;
  if (marker.reported) return `${REPORTED_GLYPH} reported: ${marker.reported.severity}`;
  return `${POTENTIAL_GLYPH} potential: ${marker.potential.severity}`;
}

const sourcesOf = (part, profile) => [...new Set(part.findings.map((f) => sourceName(f.source, profile)))].join(', ');
const countOf = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One sentence per basis, for the Explain text and for the list beside the diagram. */
export function markerSentences(marker, profile = defaultProfile()) {
  const out = [];
  if (marker.reported) out.push(`${REPORTED_GLYPH} Reported by ${sourcesOf(marker.reported, profile)}: ${countOf(marker.reported.findings.length, 'security finding')}, highest severity ${SEVERITY_WORD[marker.reported.severity]}.`);
  if (marker.potential) out.push(`${POTENTIAL_GLYPH} Potential exposure: ${countOf(marker.potential.findings.length, 'setting')} read from configuration, not a confirmed risk, highest severity ${SEVERITY_WORD[marker.potential.severity]}.`);
  return out;
}

/** The legend card (Archify renders card items as plain text). */
export function markerLegendCard(profile = defaultProfile()) {
  return {
    dot: 'rose',
    title: LEGEND_TITLE,
    items: [
      `${REPORTED_GLYPH} in a solid pill: a security finding reported by ${profile.terms.aProviderService}, such as ${profile.text.reportedExample}.`,
      `${POTENTIAL_GLYPH} in a dashed pill: ${POTENTIAL_WORDING}.`,
      'The letter is the highest severity: H high, M medium, L low, I informational.',
      'The findings are listed below and in the security and governance report.',
    ],
  };
}

const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const PILL_W = 29;
const PILL_H = 14;
const PILL_GAP = 2;
const CORNER_INSET = 5;
// Fixed colours with their own contrast, so the pill reads on every Archify theme.
const REPORTED_COLOUR = '#9f1239';
const POTENTIAL_COLOUR = '#92400e';

function pill(basis, severity, x, y, profile) {
  const title = basis === 'reported'
    ? `Security finding reported by ${profile.terms.aProviderService}, highest severity ${SEVERITY_WORD[severity]}`
    : `Potential exposure, highest severity ${SEVERITY_WORD[severity]}: read from configuration, not a confirmed risk`;
  const solid = basis === 'reported';
  const ink = solid ? '#ffffff' : POTENTIAL_COLOUR;
  const box = solid
    ? `<rect x="${x}" y="${y}" width="${PILL_W}" height="${PILL_H}" rx="${PILL_H / 2}" style="fill:${REPORTED_COLOUR};stroke:${REPORTED_COLOUR};stroke-width:1"/>`
    : `<rect x="${x}" y="${y}" width="${PILL_W}" height="${PILL_H}" rx="${PILL_H / 2}" style="fill:#ffffff;stroke:${POTENTIAL_COLOUR};stroke-width:1.2;stroke-dasharray:2.5 1.5"/>`;
  const tri = `${x + 5.5},${y + 10.5} ${x + 10},${y + 3.5} ${x + 14.5},${y + 10.5}`;
  const triangle = solid
    ? `<polygon points="${tri}" style="fill:${ink};stroke:none"/>`
    : `<polygon points="${tri}" style="fill:none;stroke:${ink};stroke-width:1.2;stroke-linejoin:round"/>`;
  return `<g data-spartanatlas-marker="${basis}" data-severity="${severity}" role="img" aria-label="${escAttr(title)}"><title>${escText(title)}</title>${box}${triangle}<text x="${x + 20.5}" y="${y + 10.5}" font-size="9" font-weight="700" text-anchor="middle" style="fill:${ink};stroke:none">${SEVERITY_LETTER[severity]}</text></g>`;
}

const NODE_RECT = /<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/;

/**
 * Draw the marker pills in the top right corner of each marked resource.
 * `markersByComponent`: Map Archify component id -> marker (from diagramMarkers).
 * A node whose box cannot be found is left as it is. Returns { html, marked: Set<componentId> }.
 */
export function injectMarkers(html, markersByComponent, profile = defaultProfile()) {
  const marked = new Set();
  let out = html;
  for (const [cid, marker] of markersByComponent) {
    const open = `<g id="node-${cid}" `;
    const positions = [];
    for (let at = out.indexOf(open); at !== -1; at = out.indexOf(open, at + 1)) positions.push(at);
    for (const pos of positions.reverse()) {
      const tail = out.slice(pos);
      const next = tail.indexOf('<g id="node-', 1);
      const own = next === -1 ? tail : tail.slice(0, next);
      const rect = NODE_RECT.exec(own);
      const labelAt = own.indexOf('<text data-node-label');
      const labelEnd = labelAt === -1 ? -1 : own.indexOf('</text>', labelAt);
      if (!rect || labelEnd === -1) continue;
      const [x, y, width] = [Number(rect[1]), Number(rect[2]), Number(rect[3])];
      const parts = [marker.reported && ['reported', marker.reported.severity], marker.potential && ['potential', marker.potential.severity]].filter(Boolean);
      // Right to left from the corner, so the first pill (reported) is on the left.
      const pills = parts.map(([basis, severity], i) => {
        const fromRight = parts.length - 1 - i;
        return pill(basis, severity, x + width - CORNER_INSET - PILL_W - fromRight * (PILL_W + PILL_GAP), y + CORNER_INSET, profile);
      }).join('');
      const insertAt = pos + labelEnd + '</text>'.length;
      out = out.slice(0, insertAt) + pills + out.slice(insertAt);
      marked.add(cid);
    }
  }
  return { html: out, marked };
}

const SAFE_HREF = /^[A-Za-z0-9][A-Za-z0-9._-]*\.html(?:#[A-Za-z0-9._~\/=&%+!?$-]*)?$/;

/**
 * The list of marked resources shown with the cards beside the diagram.
 * `entries`: [{ name, typeLabel, href, marker }]. `href` must be a same-directory
 * page (it is dropped otherwise, and the name is shown as text).
 */
export function markerListHtml(entries, profile = defaultProfile()) {
  if (!entries.length) return '';
  const items = entries.map((e) => {
    const name = e.href && SAFE_HREF.test(e.href) ? `<a href="${escAttr(e.href)}">${escText(e.name)}</a>` : `<strong>${escText(e.name)}</strong>`;
    const titles = [...(e.marker.reported?.findings ?? []).map((f) => `${REPORTED_GLYPH} ${f.title} (${SEVERITY_WORD[f.severity]}, reported)`),
      ...(e.marker.potential?.findings ?? []).map((f) => `${POTENTIAL_GLYPH} ${f.title} (${SEVERITY_WORD[f.severity]}, potential)`)];
    return `          <li>${name}<span class="spartanatlas-marker-type"> · ${escText(e.typeLabel)}</span><ul>${titles.map((t) => `<li>${escText(t)}</li>`).join('')}</ul></li>`;
  }).join('\n');
  return `      <div class="card" id="${MARKER_LIST_ID}">
        <div class="card-header">
          <div class="card-dot rose"></div>
          <h3>${LIST_TITLE}</h3>
        </div>
        <ul>
${items}
        </ul>
        <p class="spartanatlas-marker-note">${REPORTED_GLYPH} reported by ${profile.terms.aProviderService}. ${POTENTIAL_GLYPH} ${POTENTIAL_WORDING}. Each name opens the resource on the details page.</p>
      </div>
`;
}

export const MARKER_STYLE = `<style id="${MARKER_STYLE_ID}">
/* SpartanAtlas: the list of marked resources reuses Archify's card. */
#${MARKER_LIST_ID} a { color: inherit; text-underline-offset: 0.2em; font-weight: 600; }
#${MARKER_LIST_ID} ul ul { margin: 0.15rem 0 0.4rem; padding-left: 1.1rem; list-style: none; }
#${MARKER_LIST_ID} .spartanatlas-marker-type, #${MARKER_LIST_ID} .spartanatlas-marker-note { opacity: 0.75; }
#${MARKER_LIST_ID} .spartanatlas-marker-note { margin: 0.6rem 0 0; font-size: 0.8125rem; line-height: 1.5; }
[data-spartanatlas-marker] text { font-family: ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace; }
</style>`;

/** Add the list card after the legend card (or as the first card) and its style. */
export function addMarkerList(html, entries, profile = defaultProfile()) {
  const card = markerListHtml(entries, profile);
  if (!card || html.includes(`id="${MARKER_LIST_ID}"`)) return html;
  let at = -1;
  const legend = html.indexOf(`<h3>${LEGEND_TITLE}</h3>`);
  if (legend !== -1) {
    const listEnd = html.indexOf('</ul>', legend);
    const cardEnd = listEnd === -1 ? -1 : html.indexOf('</div>', listEnd);
    if (cardEnd !== -1) at = html.indexOf('\n', cardEnd) + 1 || cardEnd + '</div>'.length;
  }
  if (at === -1) {
    const cards = html.indexOf('<div class="cards">');
    if (cards === -1) return html;
    at = html.indexOf('\n', cards) + 1;
  }
  const out = html.slice(0, at) + card + html.slice(at);
  return out.replace(/<\/head>/i, `${MARKER_STYLE}\n</head>`);
}
