// Security markers on the architecture diagrams: which resources are marked, how a
// reported finding differs from a potential one, the legend and the list beside the
// diagram, and the switch that leaves the markers out. Only fictional data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { graphToArchify } from '../src/render/archify-ir.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import {
  diagramMarkers, markerTag, markerSentences, markerLegendCard, injectMarkers, markerListHtml, addMarkerList,
  POTENTIAL_WORDING, LEGEND_TITLE, LIST_TITLE, MARKER_LIST_ID, MARKER_STYLE_ID, REPORTED_GLYPH, POTENTIAL_GLYPH,
} from '../src/render/diagram-findings.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const graphOf = (path) => normalizeAzureInventory(read(path), { sourcePath: path });
const gov = () => graphOf('examples/azure-governance/inventory.json');
const nodeNamed = (graph, name) => graph.nodes.find((n) => n.name === name);
const irOf = (graph, opts = {}) => graphToArchify(graph, { output: 'index.html', title: 'Test', subtitle: 'Fictional', iconNote: 'Icons: none', ...opts });
const XSS = '<img src=x onerror=alert(1)>"\'</script>';

test('the exact honest wording for a potential marker', () => {
  assert.equal(POTENTIAL_WORDING, 'potential exposure: read from configuration, not a confirmed risk');
});

test('markers: only resources with a reported security finding or a potential exposure are marked', () => {
  const graph = gov();
  const markers = diagramMarkers(graph);
  const byName = new Map([...markers].map(([id, m]) => [graph.nodes.find((n) => n.id === id).name, m]));
  assert.deepEqual([...byName.keys()].sort(), ['nsg-web', 'sql-prod-atlas', 'stprodatlasdata', 'vm-web-01']);
  // Highest severity per basis: the NSG has an informational and a high open rule.
  assert.equal(byName.get('nsg-web').potential.severity, 'high');
  assert.equal(byName.get('nsg-web').reported.severity, 'medium');
  assert.equal(byName.get('stprodatlasdata').reported.severity, 'high');
  assert.equal(byName.get('stprodatlasdata').potential.findings.length, 2);
  assert.equal(byName.get('vm-web-01').reported.severity, 'low');
  // Highest severity first.
  assert.deepEqual(byName.get('nsg-web').potential.findings.map((f) => f.severity), ['high', 'info']);
  // Unused resources, Advisor recommendations and policy states are not exposure.
  for (const name of ['pip-unused', 'disk-old-data', 'nsg-unused', 'nic-orphan']) assert.equal(markers.has(nodeNamed(graph, name).id), false, `${name} is not marked`);
  // Every marker comes from a finding of the right kind.
  for (const [id, m] of markers) {
    const mine = graph.findings.filter((f) => f.node === id);
    assert.equal(Boolean(m.reported), mine.some((f) => f.certainty === 'reported' && f.kind === 'security'));
    assert.equal(Boolean(m.potential), mine.some((f) => f.certainty === 'potential' && f.kind === 'exposure'));
  }
});

test('markers: a graph without findings, or with none of the marked kinds, has no markers', () => {
  assert.equal(diagramMarkers(graphOf('examples/azure-vm-subnet/inventory.json')).size, 0);
  const graph = gov();
  assert.equal(diagramMarkers({ ...graph, findings: graph.findings.filter((f) => f.kind === 'unused' || f.kind === 'recommendation' || f.kind === 'compliance' || f.kind === 'permission') }).size, 0);
  assert.equal(diagramMarkers({ ...graph, findings: undefined }).size, 0);
  // A finding that names no node, or a node that is not in the graph, marks nothing.
  assert.equal(diagramMarkers({ ...graph, findings: [{ id: 'x', node: null, kind: 'exposure', certainty: 'potential', severity: 'high', title: 't', source: 'spartanatlas' }] }).size, 0);
});

test('markers: reported and potential read differently in text, not by colour', () => {
  const reported = { reported: { severity: 'high', findings: [{ title: 'a', severity: 'high', source: 'defender-for-cloud' }] } };
  const potential = { potential: { severity: 'medium', findings: [{ title: 'b', severity: 'medium', source: 'spartanatlas' }] } };
  const both = { ...reported, ...potential };
  assert.equal(markerTag(reported), '▲ reported: high');
  assert.equal(markerTag(potential), '△ potential: medium');
  assert.equal(markerTag(both), '▲ high · △ medium');
  assert.notEqual(REPORTED_GLYPH, POTENTIAL_GLYPH);
  for (const m of [reported, potential, both]) assert.ok(markerTag(m).length <= 20, 'the tag stays short, so Archify keeps the layout');
  assert.deepEqual(markerSentences(reported), ['▲ Reported by Defender for Cloud: 1 security finding, highest severity high.']);
  assert.deepEqual(markerSentences(potential), ['△ Potential exposure: 1 setting read from configuration, not a confirmed risk, highest severity medium.']);
  assert.equal(markerSentences(both).length, 2);
});

test('diagram input: marked resources carry the tag, reported ones the emphasis, and the legend explains both', () => {
  const graph = gov();
  const markers = diagramMarkers(graph);
  const { ir, ids } = irOf(graph, { markers });
  const comp = (name) => ir.components.find((c) => c.id === ids.get(nodeNamed(graph, name).id));
  assert.equal(comp('nsg-web').tag, '▲ medium · △ high');
  assert.equal(comp('nsg-web').emphasis, true);
  assert.match(comp('nsg-web').explanation, /▲ Reported by Defender for Cloud: 1 security finding, highest severity medium\. △ Potential exposure: 2 settings read from configuration, not a confirmed risk, highest severity high\.$/);
  assert.ok(comp('nsg-web').explanation.length <= 1200);
  for (const name of ['pip-unused', 'vnet-prod', 'kv-prod-atlas']) {
    const c = comp(name);
    assert.equal(c.tag, undefined, `${name} has no tag`);
    assert.equal(c.emphasis, undefined, `${name} has no emphasis`);
    assert.doesNotMatch(c.explanation, /[▲△]/);
  }
  const legend = ir.cards.filter((c) => c.title === LEGEND_TITLE);
  assert.equal(legend.length, 1);
  assert.deepEqual(legend[0], markerLegendCard());
  assert.ok(legend[0].items.some((i) => i.includes(POTENTIAL_WORDING)), 'the legend carries the exact wording');
  assert.ok(legend[0].items.some((i) => /reported by an Azure service/.test(i)));
  assert.ok(legend[0].items.some((i) => /H high, M medium, L low, I informational/.test(i)));
  assert.equal(ir.cards.length, 3);

  // Potential only: a tag in words, no emphasis.
  const potentialOnly = { ...graph, findings: graph.findings.filter((f) => f.source !== 'defender-for-cloud') };
  const p = irOf(potentialOnly, { markers: diagramMarkers(potentialOnly) });
  const sql = p.ir.components.find((c) => c.id === p.ids.get(nodeNamed(graph, 'sql-prod-atlas').id));
  assert.equal(sql.tag, '△ potential: medium');
  assert.equal(sql.emphasis, undefined);
  // Reported only.
  const reportedOnly = { ...graph, findings: graph.findings.filter((f) => f.kind !== 'exposure') };
  const r = irOf(reportedOnly, { markers: diagramMarkers(reportedOnly) });
  const st = r.ir.components.find((c) => c.id === r.ids.get(nodeNamed(graph, 'stprodatlasdata').id));
  assert.equal(st.tag, '▲ reported: high');
  assert.equal(st.emphasis, true);
});

test('diagram input: switched off, or without marked findings, it is exactly what it was', () => {
  const graph = gov();
  const plain = JSON.stringify(irOf(graph).ir);
  assert.equal(JSON.stringify(irOf(graph, { markers: new Map() }).ir), plain, 'an empty marker map changes nothing');
  assert.equal(JSON.stringify(irOf(graph, { markers: null }).ir), plain);
  assert.doesNotMatch(plain, /[▲△]|emphasis|Security markers/);
  for (const sample of ['examples/azure-vm-subnet/inventory.json', 'examples/azure-subscription/inventory.json', 'test/fixtures/two-groups-inventory.json']) {
    const g = graphOf(sample);
    assert.equal(JSON.stringify(irOf(g, { markers: diagramMarkers(g) }).ir), JSON.stringify(irOf(g).ir), `${sample} has no marked findings, so its diagram input is unchanged`);
  }
});

test('diagram input: a resource drawn from another group keeps its group tag, and each group diagram marks its own', () => {
  const graph = gov();
  for (const part of splitByGroup(graph)) {
    const markers = diagramMarkers(part.graph);
    const { ir, ids } = irOf(part.graph, { markers });
    const members = new Set(part.graph.groups[0].members);
    for (const n of part.graph.nodes) {
      const c = ir.components.find((x) => x.id === ids.get(n.id));
      if (n.status === 'resolved' && !members.has(n.id)) assert.doesNotMatch(c.tag ?? '', /[▲△]/, 'another group\'s resource shows its group');
      else assert.equal(/[▲△]/.test(c.tag ?? ''), markers.has(n.id));
    }
    assert.equal(ir.cards.some((c) => c.title === LEGEND_TITLE), markers.size > 0, `${part.group.name}: the legend is there only when something is marked`);
  }
});

// A page shaped like Archify's output: one group per node, two rects, the symbol, the label.
const nodeSvg = (cid, x, y, label) => `        <g id="node-${cid}" data-node-id="${cid}" tabindex="0" role="button">
          <title>${label}</title>
          <rect x="${x}" y="${y}" width="160" height="60" rx="8" class="c-mask"/>
          <rect x="${x}" y="${y}" width="160" height="60" rx="8" class="c-backend" stroke-width="1.5"/>
          <g aria-hidden="true" data-semantic-sigil="backend" class="t-backend" transform="translate(${x + 6} ${y + 6}) scale(0.875)"><path d="M0 0"/></g>
          <text data-node-label="" x="${x + 80}" y="${y + 28}" class="t-primary" font-size="11" font-weight="600" text-anchor="middle">${label}</text>
        </g>`;
const page = (nodes) => `<!DOCTYPE html><html><head><title>t</title></head><body>
<div class="diagram-container"><svg viewBox="0 0 800 600" data-reader-fit="">
${nodes.join('\n')}
</svg></div>
<aside class="reader-rail" id="reader-rail">
    <div class="cards">
      <div class="card">
        <div class="card-header"><div class="card-dot emerald"></div><h3>How to read this map</h3></div>
        <ul>
          <li>Solid arrow</li>
        </ul>
      </div>
      <div class="card">
        <div class="card-header"><div class="card-dot rose"></div><h3>${LEGEND_TITLE}</h3></div>
        <ul>
          <li>legend</li>
        </ul>
      </div>
      <div class="card">
        <div class="card-header"><div class="card-dot cyan"></div><h3>Where this came from</h3></div>
        <ul>
          <li>Fictional sample</li>
        </ul>
      </div>
    </div>
</aside>
</body></html>`;
const REPORTED = { reported: { severity: 'high', findings: [{ title: 'Storage account public access should be disallowed', severity: 'high', source: 'defender-for-cloud' }] } };
const POTENTIAL = { potential: { severity: 'low', findings: [{ title: 'Storage account may be reachable from any network', severity: 'low', source: 'spartanatlas' }] } };
const pillsIn = (html, cid) => {
  const at = html.indexOf(`<g id="node-${cid}" `);
  const next = html.indexOf('<g id="node-', at + 1);
  return (html.slice(at, next === -1 ? undefined : next).match(/<g data-spartanatlas-marker="[^"]*"[\s\S]*?<\/g>/g) ?? []);
};

test('the pill: drawn on marked resources only, reported and potential differ in shape and text', () => {
  const html = page([nodeSvg('r-a-111111', 10, 20, 'a'), nodeSvg('r-b-222222', 300, 20, 'b'), nodeSvg('r-c-333333', 10, 200, 'c'), nodeSvg('r-d-444444', 300, 200, 'd')]);
  const { html: out, marked } = injectMarkers(html, new Map([['r-a-111111', REPORTED], ['r-b-222222', POTENTIAL], ['r-c-333333', { ...REPORTED, ...POTENTIAL }], ['r-missing-000000', REPORTED]]));
  assert.deepEqual([...marked].sort(), ['r-a-111111', 'r-b-222222', 'r-c-333333']);
  const [a] = pillsIn(out, 'r-a-111111');
  const [b] = pillsIn(out, 'r-b-222222');
  assert.equal(pillsIn(out, 'r-a-111111').length, 1);
  assert.equal(pillsIn(out, 'r-b-222222').length, 1);
  assert.equal(pillsIn(out, 'r-c-333333').length, 2, 'both pills when both apply');
  assert.equal(pillsIn(out, 'r-d-444444').length, 0, 'an unmarked resource has no pill');
  // Reported: solid pill, filled triangle, severity letter H.
  assert.match(a, /data-spartanatlas-marker="reported" data-severity="high"/);
  assert.doesNotMatch(a, /stroke-dasharray/);
  assert.match(a, /<polygon [^>]*style="fill:#ffffff;stroke:none"/);
  assert.match(a, />H<\/text>/);
  assert.match(a, /<title>Security finding reported by an Azure service, highest severity high<\/title>/);
  // Potential: dashed pill, hollow triangle, severity letter L, and the honest wording.
  assert.match(b, /data-spartanatlas-marker="potential" data-severity="low"/);
  assert.match(b, /stroke-dasharray/);
  assert.match(b, /<polygon [^>]*style="fill:none;/);
  assert.match(b, />L<\/text>/);
  assert.match(b, /<title>Potential exposure, highest severity low: read from configuration, not a confirmed risk<\/title>/);
  // Inside the box, in its top right corner, clear of the symbol on the left.
  const xs = [...a.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  assert.ok(xs[0][0] >= 10 + 80 && xs[0][0] + xs[0][2] <= 10 + 160 && xs[0][1] >= 20 && xs[0][1] <= 20 + 20);
  // Reported sits left of potential when both are drawn.
  const [first, second] = pillsIn(out, 'r-c-333333');
  assert.match(first, /"reported"/);
  assert.match(second, /"potential"/);
  assert.ok(Number(first.match(/<rect x="([\d.]+)"/)[1]) < Number(second.match(/<rect x="([\d.]+)"/)[1]));
  // Nothing else on the page moved.
  assert.equal(out.replace(/<g data-spartanatlas-marker="[^"]*"[\s\S]*?<\/g>/g, ''), html);
  assert.equal(injectMarkers(html, new Map()).html, html);
});

test('the list beside the diagram: names, links to the details page, wording, and hostile text escaped', () => {
  const entries = [
    { name: 'stprodatlasdata', typeLabel: 'Storage account', href: 'rg-prod-data.details.html#r-stprodatlasdata-abc123', marker: { ...REPORTED, ...POTENTIAL } },
    { name: XSS, typeLabel: XSS, href: 'javascript:alert(1)', marker: { potential: { severity: 'medium', findings: [{ title: XSS, severity: 'medium', source: 'spartanatlas' }] } } },
    { name: 'elsewhere', typeLabel: 'Disk', href: '../other/page.html', marker: POTENTIAL },
    { name: 'remote', typeLabel: 'Disk', href: 'https://example.invalid/x.html', marker: POTENTIAL },
  ];
  const card = markerListHtml(entries);
  assert.match(card, new RegExp(`<div class="card" id="${MARKER_LIST_ID}">`));
  assert.match(card, new RegExp(`<h3>${LIST_TITLE}</h3>`));
  assert.match(card, /<a href="rg-prod-data\.details\.html#r-stprodatlasdata-abc123">stprodatlasdata<\/a>/);
  assert.match(card, /▲ Storage account public access should be disallowed \(high, reported\)/);
  assert.match(card, /△ Storage account may be reachable from any network \(low, potential\)/);
  assert.ok(card.includes(`△ ${POTENTIAL_WORDING}.`));
  // Only same-directory pages are linked; anything else is shown as text.
  assert.equal((card.match(/<a /g) ?? []).length, 1);
  assert.doesNotMatch(card, /javascript:|\.\.\/other|example\.invalid/);
  assert.doesNotMatch(card, /<img|<\/script>|onerror=alert\(1\)>/);
  assert.ok(card.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(markerListHtml([]), '');
});

test('the list is added once, after the legend card, and brings no network reference', () => {
  const html = page([nodeSvg('r-a-111111', 10, 20, 'a')]);
  const entries = [{ name: 'a', typeLabel: 'Storage account', href: 'index.details.html#r-a', marker: REPORTED }];
  const out = addMarkerList(html, entries);
  const at = (needle) => out.indexOf(needle);
  assert.ok(at(`<h3>${LEGEND_TITLE}</h3>`) < at(`id="${MARKER_LIST_ID}"`) && at(`id="${MARKER_LIST_ID}"`) < at('<h3>Where this came from</h3>'));
  assert.equal((out.match(new RegExp(`id="${MARKER_LIST_ID}"`, 'g')) ?? []).length, 1);
  assert.equal((out.match(new RegExp(`id="${MARKER_STYLE_ID}"`, 'g')) ?? []).length, 1);
  assert.equal(addMarkerList(out, entries), out, 'adding twice changes nothing');
  assert.equal(addMarkerList(html, []), html, 'no entries, no change');
  // Without the legend card the list is the first card.
  const noLegend = html.replace(new RegExp(`<div class="card">\\s*<div class="card-header"><div class="card-dot rose"></div><h3>${LEGEND_TITLE}</h3></div>[\\s\\S]*?</div>\\n`), '');
  assert.doesNotMatch(noLegend, new RegExp(LEGEND_TITLE));
  const first = addMarkerList(noLegend, entries);
  assert.ok(first.indexOf(`id="${MARKER_LIST_ID}"`) < first.indexOf('How to read this map'));
  // What was added names no host and loads nothing.
  const added = injectMarkers(out, new Map([['r-a-111111', REPORTED]])).html.replace(html, '');
  for (const text of [added, markerListHtml(entries), injectMarkers(html, new Map([['r-a-111111', { ...REPORTED, ...POTENTIAL }]])).html.slice(html.indexOf('<svg'))]) {
    assert.doesNotMatch(text, /https?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}|url\(|@import|<script|<link|<iframe|\ssrc=/i);
  }
});

// One real render through Archify, with and without the switch.
test('render: markers on the page by default, none with --no-findings-on-diagram', { timeout: 600000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-markers-'));
  try {
    const inventory = JSON.parse(read('examples/azure-vm-subnet/inventory.json'));
    const sub = inventory.scope.subscriptionId;
    const rg = inventory.scope.resourceGroup;
    const vm = inventory.resources.find((r) => /virtualmachines$/i.test(r.type));
    const nsgId = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Network/networkSecurityGroups/nsg-open`;
    inventory.resources.push({
      id: nsgId, name: 'nsg-open', type: 'microsoft.network/networksecuritygroups', location: vm.location, resourceGroup: rg, subscriptionId: sub,
      properties: {
        subnets: [{ id: `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Network/virtualNetworks/vnet-atlas-demo/subnets/snet-web` }],
        securityRules: [{ name: 'allow-rdp', properties: { access: 'Allow', direction: 'Inbound', protocol: 'Tcp', sourceAddressPrefix: '*', destinationPortRange: '3389', priority: 100 } }],
      },
    });
    inventory.governance = { security: [{ id: `${vm.id}/providers/Microsoft.Security/assessments/ffffffff-0000-0000-0000-000000000001`, resourceId: vm.id, name: `Assessment ${XSS}`, severity: 'High', status: 'Unhealthy', description: 'Fictional.' }] };
    inventory.sections = { resources: { status: 'ok', count: inventory.resources.length }, security: { status: 'ok', count: 1 } };
    writeFileSync(join(dir, 'inventory.json'), JSON.stringify(inventory, null, 2));
    const run = (args) => execFileSync(process.execPath, [join(ROOT, 'bin', 'spartanatlas.mjs'), 'render', 'inventory.json', ...args], { cwd: dir, encoding: 'utf8' });

    run(['--out', join('on', 'index.html')]);
    const on = readFileSync(join(dir, 'on', 'index.html'), 'utf8');
    const ir = JSON.parse(readFileSync(join(dir, 'on', 'index.archify.json'), 'utf8'));
    const vmNode = ir.components.find((c) => c.label === vm.name);
    const nsgNode = ir.components.find((c) => c.label === 'nsg-open');
    assert.equal(vmNode.tag, '▲ reported: high');
    assert.equal(vmNode.emphasis, true);
    assert.equal(nsgNode.tag, '△ potential: high');
    assert.equal(nsgNode.emphasis, undefined);
    assert.equal(pillsIn(on, vmNode.id).length, 1);
    assert.match(pillsIn(on, vmNode.id)[0], /data-spartanatlas-marker="reported" data-severity="high"/);
    assert.match(pillsIn(on, nsgNode.id)[0], /data-spartanatlas-marker="potential" data-severity="high"/);
    assert.equal((on.match(/<g data-spartanatlas-marker=/g) ?? []).length, 2, 'two marked resources, two pills');
    // Legend, list and links to the details page.
    assert.ok(on.includes(`<h3>${LEGEND_TITLE}</h3>`));
    assert.ok(on.includes(POTENTIAL_WORDING));
    const list = on.slice(on.indexOf(`id="${MARKER_LIST_ID}"`), on.indexOf('<h3>Where this came from</h3>'));
    assert.match(list, new RegExp(`<a href="index\\.details\\.html#[^"]+">${vm.name}</a>`));
    assert.match(list, /<a href="index\.details\.html#[^"]+">nsg-open<\/a>/);
    assert.match(list, /△ Remote Desktop \(3389\) may be reachable from the internet \(high, potential\)/);
    const details = readFileSync(join(dir, 'on', 'index.details.html'), 'utf8');
    for (const m of list.matchAll(/<a href="index\.details\.html#([^"]+)"/g)) assert.ok(details.includes(`id="${m[1]}"`), `the details page has the entry ${m[1]}`);
    // The hostile assessment name is text everywhere.
    assert.ok(list.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.doesNotMatch(on, /<img src=x/);

    const stdout = run(['--no-findings-on-diagram', '--out', join('off', 'index.html')]);
    assert.match(stdout, /Wrote /);
    const off = readFileSync(join(dir, 'off', 'index.html'), 'utf8');
    const irOff = JSON.parse(readFileSync(join(dir, 'off', 'index.archify.json'), 'utf8'));
    assert.doesNotMatch(off, /data-spartanatlas-marker|spartanatlas-exposure|Security markers on this map|[▲△]/);
    assert.ok(irOff.components.every((c) => !/[▲△]/.test(c.tag ?? '') && c.emphasis === undefined));
    assert.equal(irOff.cards.length, 2);
    // The findings are still in the report beside the diagram.
    assert.match(readFileSync(join(dir, 'off', 'index.governance.html'), 'utf8'), /Remote Desktop \(3389\) may be reachable from the internet/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('help names the switch', () => {
  const help = execFileSync(process.execPath, [join(ROOT, 'bin', 'spartanatlas.mjs'), '--help'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(help, /--no-findings-on-diagram/);
});
