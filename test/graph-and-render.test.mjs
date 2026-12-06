import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { validateGraph } from '../src/graph/graph.mjs';
import { parseWithLines, fieldPath } from '../src/util/json-locate.mjs';
import { normalizeAzureInventory } from '../src/providers/azure/normalize.mjs';
import { graphToArchify, displayLabel, labelSize } from '../src/render/archify-ir.mjs';
import { splitByGroup } from '../src/graph/split.mjs';
import { redact, keyFacts, headlineFact, SECRET_MARK } from '../src/report/facts.mjs';
import { detailsPage, resourceAnchor } from '../src/report/details-page.mjs';
import { SAMPLES as DEMO_SAMPLES, parseDemoArgs } from '../scripts/demo.mjs';
import { injectIcons, archifyPath } from '../src/render/archify.mjs';
import { rewriteLinks, buildPages } from '../scripts/build-wiki.mjs';
import { adjustViewer, diagramViewBox, VIEWER_STYLE_ID, VIEWER_SCRIPT_ID, BACK_LINK_ID } from '../src/render/viewer.mjs';
import { readZipEntries } from '../src/util/zip.mjs';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SAMPLE = 'examples/azure-vm-subnet/inventory.json';
const graph = normalizeAzureInventory(readFileSync(join(ROOT, SAMPLE), 'utf8'), { sourcePath: SAMPLE });

test('json-locate maps pointers to lines', () => {
  const { lines } = parseWithLines('{\n  "a": [\n    {"b": "x\\"y"},\n    2\n  ]\n}');
  assert.equal(lines.get('/a'), 2);
  assert.equal(lines.get('/a/0/b'), 3);
  assert.equal(lines.get('/a/1'), 4);
  assert.equal(fieldPath(['properties', 'list', 0, 'id']), 'properties.list[0].id');
});

test('graph validation catches broken graphs', () => {
  const bad = structuredClone(graph);
  bad.nodes.push({ ...bad.nodes[0] });
  bad.edges.push({ ...bad.edges[0], id: 'x', to: 'azure:/missing' });
  bad.edges.push({ ...bad.edges[1], id: 'y', derivation: 'inferred', reason: undefined });
  bad.nodes[1] = { ...bad.nodes[1], id: 'no-scope' };
  const problems = validateGraph(bad).join('\n');
  assert.match(problems, /duplicate/);
  assert.match(problems, /unknown node "azure:\/missing"/);
  assert.match(problems, /inferred links must say why/);
  assert.match(problems, /not a scoped ID/);
});

test('Archify IR carries evidence, membership, unresolved and inferred marks', () => {
  const { ir, ids } = graphToArchify(graph, { output: 'x.html', title: 't', subtitle: 's', iconNote: 'Icons: test' });
  const comp = (name) => ir.components.find((c) => c.id === ids.get(graph.nodes.find((n) => n.name === name).id));
  const conn = (a, b) => ir.connections.find((c) => c.from === comp(a).id && c.to === comp(b).id);

  assert.equal(conn('vm-web-01', 'nic-web-01').label, 'networkProfile.networkInterfaces[0].id');
  assert.equal(conn('nic-web-01', 'snet-web').label, 'ipConfigurations[0].properties.subnet.id');
  assert.equal(conn('nic-web-01', 'nsg-web').variant, 'dashed');
  assert.match(conn('nic-web-01', 'nsg-web').label, /unresolved/);
  assert.equal(conn('HealthMonitor', 'vm-web-01').variant, 'dashed');
  assert.match(conn('HealthMonitor', 'vm-web-01').label, /inferred/);

  assert.equal(comp('nsg-web').type, 'external');
  assert.match(comp('vm-web-01').explanation, /properties\.networkProfile\.networkInterfaces\[0\]\.id on vm-web-01 \(examples\/azure-vm-subnet\/inventory\.json line \d+\)/);
  assert.match(comp('nic-web-01').explanation, /connects to subnet snet-web/);
  assert.ok(ir.components.every((c) => c.explanation.length <= 1200));

  assert.equal(ir.boundaries.length, 1);
  assert.match(ir.boundaries[0].label, /membership only/);
  assert.ok(!ir.boundaries[0].wraps.includes(comp('nsg-web').id));
});

test('icon injection replaces only the matching node symbol', () => {
  const html = [
    '<g id="node-a" data-node-id="a"><rect/><g aria-hidden="true" data-semantic-sigil="backend" class="semantic-sigil s-backend" transform="translate(6 7) scale(0.6875)"><path d="M0"/></g><text>A</text></g>',
    '<g id="node-b" data-node-id="b"><rect/><g aria-hidden="true" data-semantic-sigil="cloud" class="semantic-sigil s-cloud" transform="translate(16 17) scale(0.6875)"><path d="M1"/></g></g>',
  ].join('\n');
  const { html: out, replaced } = injectIcons(html, new Map([['a', { svg: '<svg/>', title: 'Virtual machine' }]]));
  assert.deepEqual([...replaced], ['a']);
  assert.match(out, /<image data-spartanatlas-icon="Virtual machine" aria-hidden="true" x="6" y="7"/);
  assert.match(out, /data-semantic-sigil="cloud"/);
  assert.doesNotMatch(out, /data-semantic-sigil="backend"/);
});

test('viewer adjustments keep the drawing size and are added once', () => {
  const html = '<html><head><title>t</title></head><body><svg viewBox="0 0 560 738" role="img" data-reader-fit="intrinsic-height"></svg><script>var a = "</body>";</script></body></html>';
  assert.deepEqual(diagramViewBox(html), { width: 560, height: 738 });
  const out = adjustViewer(html);
  assert.match(out, /height: calc\(var\(--archify-diagram-max-width\) \* 738 \/ 560\)/);
  assert.ok(out.indexOf(`id="${VIEWER_STYLE_ID}"`) < out.indexOf('</head>'));
  // The script goes before the real closing body tag, not one inside a script string.
  assert.match(out, new RegExp(`id="${VIEWER_SCRIPT_ID}"[\\s\\S]*</script>\\n</body></html>$`));
  assert.equal(adjustViewer(out), out);
  // Without a recognizable diagram the layout rule is skipped; the keyboard order still applies.
  const bare = adjustViewer('<html><head></head><body></body></html>');
  assert.doesNotMatch(bare, new RegExp(VIEWER_STYLE_ID));
  assert.match(bare, new RegExp(VIEWER_SCRIPT_ID));
  assert.equal(adjustViewer(bare), bare);
});

test('zip reader reads stored and deflated entries', () => {
  const entries = [['a/Icons/x.svg', Buffer.from('<svg>x</svg>'), 8], ['b.txt', Buffer.from('plain'), 0]];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data, method] of entries) {
    const body = method === 8 ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(2, 8); eocd.writeUInt16LE(2, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  const zip = readZipEntries(Buffer.concat([...locals, cd, eocd]));
  assert.equal(zip.read('a/Icons/x.svg').toString(), '<svg>x</svg>');
  assert.equal(zip.read('b.txt').toString(), 'plain');
  assert.equal(zip.read('missing'), null);
});

const haveArchify = existsSync(archifyPath());
test('end to end: the documented demo command renders a checked, offline diagram', { skip: !haveArchify && 'Archify not installed (npm run setup)' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-'));
  try {
    const out = join(dir, 'demo.html');
    const stdout = execFileSync(process.execPath, ['bin/spartanatlas.mjs', 'render', SAMPLE, '--out', out], { cwd: ROOT, encoding: 'utf8' });
    // E1: the sample has 6 resources and one reference to a resource that was not read; the line used to count that one as a resource.
    assert.match(stdout, /6 resources, 6 links, 1 resource group\(s\); 1 unresolved/);
    const html = readFileSync(out, 'utf8');
    assert.match(html, /data-node-label="vm-web-01"/);
    assert.match(html, /data-edge-label="ipConfigurations\[0\]\.properties\.subnet\.id"/);
    assert.match(html, /<meta name="generator" content="SpartanAtlas/);
    // The viewer adjustments are present, and the Archify hooks they rely on still exist.
    assert.match(html, new RegExp(`<style id="${VIEWER_STYLE_ID}">`));
    assert.match(html, new RegExp(`<script id="${VIEWER_SCRIPT_ID}">`));
    // These are string checks only; the keyboard and layout behavior is verified in a browser (docs/decisions/0004-viewer-adjustments.md).
    for (const hook of ['id="focus-chip"', 'id="focus-kind"', 'id="focus-id"', 'class="diagram-nav', '<div class="diagram-container"', '--archify-diagram-max-width', 'data-reader-narrow', 'data-present', 'data-embed']) {
      assert.ok(html.includes(hook), `Archify viewer hook missing: ${hook}`);
    }
    assert.match(html, /<g id="node-[^"]+" data-node-id="[^"]+"[^>]* tabindex="0" role="button"[^>]* aria-pressed="false"/);
    assert.match(html, /Archify\.focus = \(function \(\) \{[\s\S]*?active: function \(\)/);
    // Nothing in the page loads from another host.
    assert.doesNotMatch(html, /<(script|img|link|image)[^>]+(src|href)="https?:/i);
    assert.doesNotMatch(html, /url\(\s*['"]?https?:/i);
    assert.deepEqual(validateGraph(JSON.parse(readFileSync(join(dir, 'demo.graph.json'), 'utf8'))), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render refuses an empty inventory with guidance', () => {
  const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'render', 'test/fixtures/empty-inventory.json', '--out', join(tmpdir(), 'never.html')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /nothing to draw/);
  assert.match(r.stderr, /Reader/);
});

const ICONS = join(ROOT, 'vendor', 'icons', 'azure', 'Azure_Public_Service_Icons_V25.zip');
test('every mapped Azure icon exists in the verified package', { skip: !existsSync(ICONS) && 'Azure icon package not installed (docs/icons.md)' }, async () => {
  const { AZURE_TYPES, AZURE_ICON_PACKAGE } = await import('../src/providers/azure/types.mjs');
  const { openIconPackage } = await import('../src/render/icons.mjs');
  const pkg = openIconPackage(ICONS);
  assert.equal(pkg.sha256, AZURE_ICON_PACKAGE.sha256);
  for (const [type, t] of Object.entries(AZURE_TYPES)) {
    if (!t.icon) continue;
    const svg = pkg.lookup(t.icon);
    assert.ok(svg, `${type}: ${t.icon} missing from package`);
    assert.match(svg.toString('utf8'), /<svg[\s>]/);
  }
});

test('render explains malformed JSON and non-inventory files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-'));
  try {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{"format": ');
    let r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'render', bad], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /bad\.json is not valid JSON/);
    const other = join(dir, 'other.json');
    writeFileSync(other, '[]');
    r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'render', other], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Not a SpartanAtlas Azure inventory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('long explanations keep whole sentences and point to the graph file', () => {
  const big = structuredClone(graph);
  const vnet = big.nodes.find((n) => n.name === 'vnet-atlas-demo');
  for (let i = 0; i < 40; i++) {
    const id = `${vnet.id}/subnets/extra-${i}`;
    big.nodes.push({ ...big.nodes.find((n) => n.name === 'snet-data'), id, name: `extra-${i}` });
    big.edges.push({ ...big.edges.find((e) => e.kind === 'contains'), id: `x${i}`, to: id });
  }
  const { ir, ids } = graphToArchify(big, { output: 'x.html', title: 't', subtitle: 's', iconNote: 'i' });
  const text = ir.components.find((c) => c.id === ids.get(vnet.id)).explanation;
  assert.ok(text.length <= 1200);
  assert.match(text, /more statement\(s\) are in the \.graph\.json file\.$/);
});

test('doctor reports missing PowerShell as information, not a failure', { skip: !haveArchify && 'Archify not installed (npm run setup)' }, () => {
  const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', 'doctor'], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, SPARTANATLAS_PWSH: join(tmpdir(), 'spartanatlas-no-such-pwsh') },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^info PowerShell not found as ".*spartanatlas-no-such-pwsh" \(needed only for Azure discovery/m);
});

test('wiki pages link to wiki pages, repository files and anchors correctly', () => {
  const md = '[Graph](graph-format.md#links) [ADR](decisions/0002-user-supplied-icons.md) [Readme](../README.md) [Top](#top) [Web](https://example.com/a.md) ![Mark](../assets/brand/spartanatlas-helm.png)';
  assert.equal(rewriteLinks(md, 'docs/icons.md'),
    '[Graph](Graph-format#links) [ADR](https://github.com/CloudSpartanLabs/SpartanAtlas/blob/main/docs/decisions/0002-user-supplied-icons.md) [Readme](https://github.com/CloudSpartanLabs/SpartanAtlas/blob/main/README.md) [Top](#top) [Web](https://example.com/a.md) ![Mark](https://github.com/CloudSpartanLabs/SpartanAtlas/raw/main/assets/brand/spartanatlas-helm.png)');
  const pages = buildPages();
  assert.deepEqual([...pages.keys()].sort(), ['Acceptance-checklist.md', 'Authentication.md', 'Automation.md', 'Azure-coverage.md', 'Azure-discovery.md', 'Comparison.md', 'Development.md', 'Diagrams.md', 'Documentation.md', 'Explore-search-trace-and-compare.md', 'Graph-format.md', 'Home.md', 'How-it-works.md', 'Icons.md', 'Installation.md', 'Inventory-format.md', 'Network-topology.md', 'Performance.md', 'Platforms.md', 'Reports-and-exports.md', 'Roadmap.md', 'Samples.md', 'Security-and-governance.md', 'Snapshots.md', 'Troubleshooting.md', 'User-guide.md', '_Footer.md', '_Sidebar.md']);
  assert.ok(![...pages.keys()].some((name) => /handoff|decision/i.test(name)), 'contributor documents are not published');
});

const TWO_GROUPS = join(ROOT, 'test', 'fixtures', 'two-groups-inventory.json');

test('a multi-group graph splits into one graph per group, keeping cross-group neighbours', () => {
  const graph = normalizeAzureInventory(readFileSync(TWO_GROUPS, 'utf8'), { sourcePath: 'test/fixtures/two-groups-inventory.json' });
  const parts = splitByGroup(graph);
  assert.deepEqual(parts.map((p) => [p.group.name, p.slug, p.counts.resources, p.counts.crossGroupLinks]),
    [['rg-atlas-demo', 'rg-atlas-demo', 6, 1], ['rg-atlas-shared', 'rg-atlas-shared', 1, 1]]);
  for (const p of parts) assert.deepEqual(validateGraph(p.graph), [], p.group.name);
  const { ir } = graphToArchify(parts[0].graph, { output: 'x.html', title: 't', subtitle: 's', iconNote: 'i' });
  const nsg = ir.components.find((c) => c.label === 'nsg-web');
  assert.equal(nsg.type, 'external');
  assert.equal(nsg.sublabel, 'Network security group, other group');
  assert.equal(nsg.tag, 'rg-atlas-shared');
  assert.match(nsg.explanation, /drawn in full in the diagram for resource group rg-atlas-shared/);
  assert.ok(!ir.boundaries[0].wraps.includes(nsg.id), 'a neighbour is never drawn inside this group');
});

test('long generated names are shortened on the diagram only', () => {
  assert.equal(displayLabel('vm-web-01'), 'vm-web-01');
  assert.equal(displayLabel('vm-demo-01_OsDisk_1_0123456789abcdef0123456789abcdef'), 'vm-demo-01_OsDisk_1_01234567…');
  assert.equal(displayLabel('DefaultWorkspace-00000000-0000-0000-0000-000000000000-EUS'), 'DefaultWorkspace-00000000…-EUS');
  assert.equal(labelSize('short'), null);
  assert.deepEqual(labelSize('x'.repeat(40)), [264, 60]);
});

test('render draws one diagram per resource group and an index', { skip: !haveArchify && 'Archify not installed (npm run setup)' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spartanatlas-'));
  try {
    const out = join(dir, 'index.html');
    const stdout = execFileSync(process.execPath, ['bin/spartanatlas.mjs', 'render', TWO_GROUPS, '--out', out], { cwd: ROOT, encoding: 'utf8' });
    assert.match(stdout, /and 2 resource group diagrams/);
    const index = readFileSync(out, 'utf8');
    assert.match(index, /<title>Azure: Fictional Subscription<\/title>/);
    assert.match(index, /href="groups\/rg-atlas-demo\.html">rg-atlas-demo</);
    assert.match(index, /href="groups\/rg-atlas-shared\.html">rg-atlas-shared</);
    assert.doesNotMatch(index, /<(script|img|link)[^>]+(src|href)="https?:/i);
    const page = readFileSync(join(dir, 'groups', 'rg-atlas-demo.html'), 'utf8');
    assert.match(page, new RegExp(`<nav id="${BACK_LINK_ID}"[^>]*><a href="\\.\\./index\\.html">`));
    assert.match(page, /Network security group, other group/);
    assert.ok(existsSync(join(dir, 'groups', 'rg-atlas-shared.html')));
    assert.deepEqual(validateGraph(JSON.parse(readFileSync(join(dir, 'index.graph.json'), 'utf8'))), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('demo/ is published, so it holds only the fictional subscription', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
  const demo = join(ROOT, 'demo');
  if (!existsSync(demo)) return;
  for (const f of walk(demo).filter((f) => /\.(html|json)$/.test(f))) {
    const ids = readFileSync(f, 'utf8').match(/\/subscriptions\/[0-9a-f-]{36}/gi) ?? [];
    assert.deepEqual(ids.filter((id) => !id.endsWith('00000000-0000-0000-0000-000000000000')), [], f);
  }
  for (const s of DEMO_SAMPLES.filter((x) => existsSync(join(ROOT, x.inventory)))) assert.equal(JSON.parse(readFileSync(join(ROOT, s.inventory), 'utf8')).source, 'fixture');
});

test('secrets are removed from every property and only their names are kept', () => {
  const { value, secrets } = redact({
    properties: {
      adminPassword: 'hunter2', adminUsername: 'atlasadmin', keyVaultUri: 'https://kv.example.invalid/', keySource: 'Microsoft.Storage',
      publicKeys: [{ keyData: 'ssh-rsa AAAA fictional' }], primaryKey: 'abc', settings: { clientSecret: 'x', tokenExpiry: '1h' },
      note: 'Endpoint=sb://x.example.invalid/;SharedAccessKeyName=a;SharedAccessKey=fictional', disablePassword: true, adminPassword2: null,
      callRateLimit: { rules: [{ key: 'token', matchPatterns: [] }] }, osProfile: { secrets: [{ sourceVault: { id: '/subscriptions/x' } }] },
      accessPolicies: [{ permissions: { secrets: ['get', 'list'] } }], endpoints: { Token: 'https://token.example.invalid/' }, syncNtlmPasswords: 'Enabled',
    },
  });
  assert.deepEqual(secrets.sort(), ['properties.adminPassword', 'properties.note', 'properties.primaryKey', 'properties.settings.clientSecret'].sort());
  assert.equal(value.properties.adminPassword, SECRET_MARK);
  assert.equal(value.properties.adminUsername, 'atlasadmin');
  assert.equal(value.properties.keyVaultUri, 'https://kv.example.invalid/');
  assert.equal(value.properties.publicKeys[0].keyData, 'ssh-rsa AAAA fictional');
  assert.equal(value.properties.settings.tokenExpiry, '1h');
  assert.doesNotMatch(JSON.stringify(value), /hunter2|SharedAccessKey=fictional|"abc"/);
});

test('key facts describe a resource and never show a secret', () => {
  const vm = {
    id: '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm-1',
    type: 'microsoft.compute/virtualmachines', zones: ['1'],
    properties: {
      hardwareProfile: { vmSize: 'Standard_B2s' },
      storageProfile: { osDisk: { osType: 'Linux' }, imageReference: { publisher: 'Canonical', offer: 'ubuntu', sku: 'server', version: 'latest' } },
      osProfile: { computerName: 'vm-1', adminPassword: 'hunter2' },
    },
  };
  const facts = new Map(keyFacts(vm));
  assert.equal(facts.get('Size'), 'Standard_B2s');
  assert.equal(facts.get('Operating system'), 'Linux');
  assert.equal(facts.get('Image'), 'Canonical / ubuntu / server / latest');
  assert.equal(facts.get('Availability zone'), '1');
  assert.equal(headlineFact(vm), 'Standard_B2s');
  assert.doesNotMatch(JSON.stringify([...facts]), /hunter2/);
  const nic = { type: 'microsoft.network/networkinterfaces', properties: { ipConfigurations: [{ properties: { privateIPAddress: '10.0.0.4', privateIPAllocationMethod: 'Dynamic' } }] } };
  assert.equal(new Map(keyFacts(nic)).get('Private IP addresses'), '10.0.0.4 (Dynamic)');
  assert.equal(headlineFact(nic), '10.0.0.4');
});

test('the details page lists every resource with facts, links and redacted properties', () => {
  const text = readFileSync(join(ROOT, 'examples', 'azure-subscription', 'inventory.json'), 'utf8');
  const graph = normalizeAzureInventory(text, { sourcePath: 'examples/azure-subscription/inventory.json' });
  const html = detailsPage({ graph, inventory: JSON.parse(text), title: 'T', subtitle: 'S', generator: 'test' });
  for (const n of graph.nodes.filter((x) => x.status === 'resolved')) assert.ok(html.includes(`id="${resourceAnchor(n)}"`), n.name);
  assert.match(html, /Secrets present: 1\.<\/strong>.*<code>properties\.exportConnectionString<\/code>/);
  assert.doesNotMatch(html, /fictional-sample-value/);
  assert.match(html, /Standard_B2s/);
  assert.doesNotMatch(html, /<script|https?:\/\/(?!evhns|kv-atlas|[a-z0-9.-]*\.vault\.azure\.net)[^"<\s]*\.(js|css|woff)/i);
});

test('npm run demo accepts -Full and --full, and rejects unknown options', () => {
  assert.deepEqual(parseDemoArgs([]), { full: false, publish: false, unknown: [] });
  assert.deepEqual(parseDemoArgs(['-Full']), { full: true, publish: false, unknown: [] });
  assert.deepEqual(parseDemoArgs(['--full']), { full: true, publish: false, unknown: [] });
  assert.deepEqual(parseDemoArgs(['--publish']), { full: true, publish: true, unknown: [] });
  assert.deepEqual(parseDemoArgs(['-Fast']).unknown, ['-Fast']);
});

test('compact arrow labels keep the last two field segments', async () => {
  const { compactArrowField } = await import('../src/render/archify-ir.mjs');
  assert.equal(compactArrowField('properties.ipConfigurations[0].properties.subnet.id'), '…subnet.id');
  assert.equal(compactArrowField('properties.networkSecurityGroup.id'), 'networkSecurityGroup.id');
  assert.equal(compactArrowField('id'), 'id');
});
