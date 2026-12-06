// Child and instance records in the resource details: listed under the resource they
// belong to, not as resources of the group (src/graph/child-records.mjs). Each row is
// built from key facts, which read a redacted record, so a secret is never shown here.

import { childRecordsByOwner, isChildRecord } from '../graph/child-records.mjs';

export const CHILD_NOTE = 'Child and instance records are parts of this resource. They are counted apart from resources and are not drawn as boxes in the group diagrams.';
export const ORPHAN_TITLE = 'Child records whose resource is not in this inventory';

/**
 * @param graph
 * @param opts.esc     HTML escape
 * @param opts.table   the report's table helper (rows, { head, cls, cols })
 * @param opts.factsOf (node) => [[label, text], ...] key facts of the node's record (already redacted)
 * @returns {{ under(node): string, orphans(): string, owns(ownerId, otherId): boolean, count: number }}
 */
export function childTables(graph, { esc, table, factsOf }) {
  const byOwner = childRecordsByOwner(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // A record deeper than one level says what it sits under (an instance's interface under the instance).
  const directParent = new Map();
  for (const e of graph.edges) if (e.kind === 'parent' && isChildRecord(byId.get(e.from))) directParent.set(e.from, e.to);
  const row = (owner) => (n) => {
    const facts = factsOf(n).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('; ');
    const parent = byId.get(directParent.get(n.id));
    const under = parent && (!owner || parent.id !== owner.id) ? `<span class="muted type-note">under ${esc(parent.name)}</span>` : '';
    return [`${esc(n.name)}${under}`, esc(n.typeLabel), facts || '<span class="muted">No key facts for this type.</span>'];
  };
  const block = (title, nodes, owner, note) => `<details class="children"><summary>${esc(title)} <span class="count">${nodes.length}</span></summary>
  <p class="muted small">${esc(note)}</p>
  ${table(nodes.map(row(owner)), { head: ['Name', 'Kind', 'Key facts'], cls: 'links', cols: ['26%', '24%', '50%'] })}
  </details>`;
  const orphans = graph.nodes.filter((n) => n.status === 'resolved' && isChildRecord(n) && !n.details.childOf)
    .sort((a, b) => String(a.typeLabel).localeCompare(String(b.typeLabel)) || String(a.name).localeCompare(String(b.name)));
  return {
    count: [...byOwner.values()].reduce((s, l) => s + l.length, 0) + orphans.length,
    owns: (ownerId, otherId) => byId.get(otherId)?.details?.childOf === ownerId && isChildRecord(byId.get(otherId)),
    under: (node) => (byOwner.has(node.id) ? block('Child and instance records', byOwner.get(node.id), node, CHILD_NOTE) : ''),
    orphans: () => (orphans.length ? `<section class="group outside" aria-labelledby="orphans-h"><header class="group-banner muted-banner"><h2 id="orphans-h"><span class="eyebrow">Child records</span> ${esc(ORPHAN_TITLE)}</h2><p class="group-stats">These records were read, but the resource they belong to was not, so they cannot be listed under it.</p></header>
  ${block(ORPHAN_TITLE, orphans, null, 'Each is named with the kind of record it is; its links are in the relationship tables.')}</section>` : ''),
  };
}
