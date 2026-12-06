// The index page for an inventory that spans several resource groups: one row per
// group with its counts and a link to its diagram, grouped by subscription when
// there are several, plus links to the explorer and the reports. Self-contained
// and offline, like the diagrams: no scripts, no external fonts or images.

import { defaultProfile } from '../providers/registry.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function groupTable(caption, groups, showFindings, t) {
  const rows = groups.map((g) => `      <tr>
        <th scope="row">${g.notDrawn ? `${g.atlasHref ? `<a href="${esc(g.atlasHref)}">${esc(g.name)}</a>` : esc(g.name)} <span class="tagline">architecture diagram not drawn</span>` : g.href ? `<a href="${esc(g.href)}">${esc(g.name)}</a>` : `${esc(g.name)} <span class="tagline">empty</span>`}</th>
        <td>${g.counts.resources}</td>
        <td>${g.counts.links}</td>
        <td>${g.counts.crossGroupLinks}</td>
        <td>${g.counts.unresolved}</td>${showFindings ? `\n        <td>${g.counts.findings ?? 0}</td>` : ''}
        <td>${g.detailsHref ? `<a href="${esc(g.detailsHref)}" aria-label="Resource details for ${esc(g.name)}">Details</a>` : ''}${g.atlasHref ? ` · <a href="${esc(g.atlasHref)}" aria-label="Atlas view of ${esc(g.name)}">Atlas view</a>` : ''}</td>
      </tr>`).join('\n');
  return `  <div class="panel">
    <table>
      <caption>${caption}</caption>
      <thead>
        <tr><th scope="col">${esc(t.Group)}</th><th scope="col">Resources</th><th scope="col">Links</th><th scope="col">Links to other groups</th><th scope="col">Not in inventory</th>${showFindings ? '<th scope="col">Findings</th>' : ''}<th scope="col">Details</th></tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </div>`;
}

/**
 * @param opts.title      page title, for example "<provider>: <account>"
 * @param opts.subtitle   one sentence under the title
 * @param opts.groups     [{ name, href, detailsHref, account?, counts: { resources, links, crossGroupLinks, unresolved, inferred, findings? } }]
 *                        A group without `href` is listed as empty.
 * @param opts.totals     { resources, links, groups }
 * @param opts.pages      optional [{ href, label, text }] links to the explorer, reports and exports
 * @param opts.diagrams   optional [{ href, label, text, group? }] the atlas diagrams, shown in their own section
 *                        A group with `atlasHref` also links to its atlas view.
 * @param opts.iconDataUri optional page icon (PNG data URI)
 * @param opts.generator  generator meta value
 * @param opts.profile    optional provider profile for the words (the default provider's when left out)
 */
export function indexPage({ title, subtitle, groups, totals, iconDataUri, generator, detailsHref, pages = [], diagrams = [], profile = defaultProfile() }) {
  const t = profile.terms;
  const showFindings = groups.some((g) => g.counts.findings !== undefined);
  const accounts = [...new Set(groups.map((g) => g.account).filter(Boolean))];
  const tables = accounts.length > 1
    ? accounts.sort((a, b) => a.localeCompare(b)).map((a) => groupTable(`<span class="eyebrow">${esc(t.Account)}</span> ${esc(a)}`, groups.filter((g) => g.account === a), showFindings, t)).join('\n')
    : groupTable(t.Groups, groups, showFindings, t);
  // Groups whose architecture diagram the layout engine rejected: said in plain words, with its reason codes.
  const notDrawn = groups.filter((g) => g.notDrawn);
  const notDrawnNote = notDrawn.length ? `  <div class="notice" role="note">
    <p><strong>${notDrawn.length === 1 ? `The architecture diagram of ${esc(notDrawn[0].name)} could not be laid out.` : `The architecture diagrams of ${notDrawn.length} ${esc(t.groups)} could not be laid out.`}</strong> The layout engine could not place ${notDrawn.length === 1 ? 'its' : 'their'} resources and links readably, so ${notDrawn.length === 1 ? 'that page was' : 'those pages were'} not written. Nothing is missing from the inventory: ${notDrawn.some((g) => g.atlasHref) ? `open the Atlas view of ${notDrawn.length === 1 ? 'the group' : 'each group'}, or its resource details.` : 'the resource details list every resource and link.'}</p>
    <details><summary>Reason codes from the layout engine</summary>
      <ul>
${notDrawn.map((g) => `        <li>${esc(g.name)}: ${g.notDrawn.codes?.length ? g.notDrawn.codes.map((c) => `<code>${esc(c)}</code>`).join(', ') : 'no code was given'}</li>`).join('\n')}
      </ul>
    </details>
  </div>
` : '';
  // The atlas diagrams, under one heading, in the order they were written, with a
  // small label where the kind of diagram changes.
  const sections = [];
  for (const d of diagrams) {
    const name = d.group ?? '';
    if (!sections.length || sections[sections.length - 1].name !== name) sections.push({ name, items: [] });
    sections[sections.length - 1].items.push(d);
  }
  const diagramCards = diagrams.length ? `  <section class="diagrams" aria-labelledby="diagrams-h">
  <h2 id="diagrams-h">Diagrams</h2>
  <p>Interactive atlas views of the same inventory: open and close boxes, search and filter, follow dependencies, switch overlays, and move things where you want them. Each is one offline page.</p>
${sections.map((sec) => `${sec.name ? `  <h3>${esc(sec.name)}</h3>\n` : ''}  <ul class="cards atlas">
${sec.items.map((p) => `    <li><a href="${esc(p.href)}"><strong>${esc(p.label)}</strong><span>${esc(p.text)}</span></a></li>`).join('\n')}
  </ul>`).join('\n')}
  </section>
` : '';
  const cards = pages.length ? `  <ul class="cards">
${pages.map((p) => `    <li><a href="${esc(p.href)}"><strong>${esc(p.label)}</strong><span>${esc(p.text)}</span></a></li>`).join('\n')}
  </ul>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator)}">
<meta name="description" content="${esc(`${totals.resources} ${t.resources} in ${totals.groups} ${t.groups}, with one diagram per group.`)}">
${iconDataUri ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #475569; --bg: #f3f4f6; --panel: #ffffff; --line: #e2e8f0; --link: #0e7490; --head: #f1f4f9; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #94a3b8; --bg: #0b1220; --panel: #111a2e; --line: #23314f; --link: #67e8f9; --head: #172442; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 2rem 1rem; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 64rem; margin: 0 auto; }
  h1 { margin: 0 0 0.25rem; font-size: 1.75rem; line-height: 1.2; }
  p { margin: 0 0 1rem; color: var(--muted); max-width: 65ch; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; overflow-x: auto; margin-bottom: 1rem; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  caption { text-align: left; padding: 1rem 1rem 0.5rem; font-weight: 600; }
  th, td { padding: 0.625rem 1rem; border-top: 1px solid var(--line); text-align: right; }
  th[scope="row"], thead th:first-child { text-align: left; white-space: normal; }
  thead th { font-size: 0.8125rem; color: var(--muted); font-weight: 600; border-top: 0; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 2px; }
  .note { margin-top: 1rem; font-size: 0.875rem; }
  .eyebrow { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); margin-right: 0.4rem; }
  .tagline { font-size: 0.75rem; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 0.5rem; margin-left: 0.4rem; font-weight: 400; }
  .cards { list-style: none; margin: 0 0 1.25rem; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0.75rem; }
  .cards a { display: block; height: 100%; padding: 0.8rem 1rem; background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; text-decoration: none; border-top: 4px solid var(--link); }
  .cards a:hover { background: var(--head); }
  .cards strong { display: block; color: var(--fg); }
  .cards span { display: block; color: var(--muted); font-size: 0.875rem; }
  .notice { margin: 0 0 1.25rem; padding: 0.8rem 1rem; background: var(--panel); border: 1px solid var(--line); border-left: 4px solid #b45309; border-radius: 0.75rem; }
  .notice p { margin: 0 0 0.4rem; }
  .notice ul { margin: 0.4rem 0 0; }
  .diagrams { margin: 0 0 1.25rem; }
  .diagrams h2 { margin: 1.5rem 0 0.25rem; font-size: 1.2rem; }
  .diagrams h3 { margin: 0.9rem 0 0.4rem; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
  .cards.atlas { margin-bottom: 0.5rem; }
  .cards.atlas a { border-top-color: #5ed6b4; }
</style>
</head>
<body>
<main>
  <h1>${esc(title)}</h1>
  <p>${esc(subtitle)}</p>
  <p>${totals.resources} ${totals.resources === 1 ? 'resource' : 'resources'}${totals.childRecords ? `, ${totals.childRecords} ${totals.childRecords === 1 ? 'child record' : 'child records'}` : ''} and ${totals.links} links in ${totals.groups} ${esc(t.groups)}${totals.groupNote ? ` (${esc(totals.groupNote)})` : ''}${accounts.length > 1 ? ` across ${accounts.length} ${esc(t.accounts)}` : ''}. Each group has its own diagram. A link to a resource in another group is drawn in both groups' diagrams, with that resource marked "other group" and the name of its group.</p>
${detailsHref ? `  <p><a href="${esc(detailsHref)}">Resource details for every group</a>: key facts, IP addresses, sizes, links and all properties. Secret values are never shown.</p>
` : ''}${notDrawnNote}${cards}
${diagramCards}
${tables}
  <p class="note">Generated by SpartanAtlas. Everything on this page and in the diagrams stays on this computer.</p>
</main>
</body>
</html>
`;
}
