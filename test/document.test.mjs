// Automated documentation (docs/documentation.md): sections, profiles, templates and
// the three renderers. Everything a document shows is data from the inventory; each
// renderer must show hostile data as text.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { SECTIONS, SECTION_IDS, PROFILES, PROFILE_NAMES, DETAIL_LEVELS, ROW_LIMITS, selectSections, buildDocument, blockKeys, workloadTagOf } from '../src/report/sections.mjs';
import { documentHtml, documentDocx } from '../src/report/document.mjs';
import { documentMarkdown, mdText, mdCode } from '../src/export/markdown.mjs';
import { TEMPLATE_SCHEMA, TEMPLATE_LIMITS, TemplateError, validateTemplate, loadTemplate } from '../src/report/document-template.mjs';
import { resolveBranding, GENERATED_WITH } from '../src/report/branding.mjs';
import { normalizeInventory } from '../src/providers/registry.mjs';
import { GRAPH_FORMAT } from '../src/graph/graph.mjs';
import { compareSnapshots } from '../src/analysis/diff.mjs';
import { loadRules, evaluateRules, withRuleFindings } from '../src/analysis/rules.mjs';
import { SECRET_MARK } from '../src/report/facts.mjs';
import { readZipSafe } from '../src/util/zip-read.mjs';
import { assertWellFormed } from './helpers/xml-check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'spartanatlas.mjs');
const example = (name, file = 'inventory.json') => join(ROOT, 'examples', name, file);
const GOV = example('azure-governance');
const read = (path) => { const text = readFileSync(path, 'utf8'); return { graph: normalizeInventory(text, { sourcePath: path }), inventory: JSON.parse(text) }; };
const gov = read(GOV);
const base = read(example('azure-governance', 'baseline.json'));
const vm = read(example('azure-vm-subnet'));
const lz = read(example('azure-landing-zone'));
const diff = compareSnapshots({ before: base, after: gov });
const OPTS = { generator: 'SpartanAtlas test' };
const doc = (o = {}, src = gov) => buildDocument(src.graph, src.inventory, { ...OPTS, ...o });
const ids = (d) => d.sections.map((s) => s.id);
const docxParts = (buffer) => new Map(readZipSafe(buffer).map((e) => [e.name, e.data]));
const docxText = (buffer) => docxParts(buffer).get('word/document.xml').toString('utf8');
/** Every text a document model holds, for wording checks. */
function texts(d) {
  const out = [d.title, d.subtitle, ...d.meta.flat()];
  const tree = (items) => (items ?? []).forEach((i) => { out.push(i.label, i.kind ?? '', i.note ?? ''); tree(i.children); });
  for (const s of d.sections) {
    out.push(s.title, s.eyebrow ?? '');
    for (const b of s.blocks) {
      if (b.text) out.push(b.text);
      if (b.title) out.push(b.title);
      if (b.empty) out.push(b.empty);
      if (b.type === 'list') out.push(...b.items);
      if (b.type === 'tree') tree(b.items);
      if (b.type === 'facts') out.push(...b.rows.flat());
      if (b.type === 'table') out.push(...b.columns.map((c) => c.label), ...b.rows.flat());
      if (b.type === 'bars') out.push(...b.items.map((i) => i.label));
    }
  }
  return out.map(String);
}

// ---------------------------------------------------------------- registry and profiles

test('sections: every section is a named unit with a title, audience tags and a data function', () => {
  assert.equal(new Set(SECTION_IDS).size, SECTION_IDS.length);
  for (const s of SECTIONS) {
    assert.match(s.id, /^[a-z][a-z-]+$/);
    assert.equal(typeof s.title, 'function');
    assert.equal(typeof s.data, 'function');
    assert.ok(Array.isArray(s.audience) && s.audience.length > 0, s.id);
    assert.ok(s.about.length > 10, s.id);
  }
  for (const id of ['overview', 'scope', 'hierarchy', 'inventory-by-group', 'inventory-by-type', 'inventory-by-region', 'resource-configuration', 'network', 'workloads', 'dependencies', 'access', 'governance', 'findings', 'orphaned', 'cost', 'changes', 'audit-evidence', 'glossary', 'limits']) assert.ok(SECTION_IDS.includes(id), id);
});

test('sections: the block model is provider-neutral data: known block types, plain text, nothing HTML-specific', () => {
  const TYPES = ['heading', 'para', 'list', 'tree', 'facts', 'table', 'bars', 'callout'];
  for (const src of [gov, vm, lz]) {
    const d = doc({ profile: 'full', diff: src === gov ? diff : null }, src);
    for (const s of d.sections) {
      assert.ok(s.blocks.length > 0, s.id);
      for (const b of s.blocks) {
        assert.ok(TYPES.includes(b.type), `${s.id}: ${b.type}`);
        if (b.type === 'table') {
          assert.match(b.key, /^[a-z0-9-]+$/);
          for (const r of b.rows) { assert.equal(r.length, b.columns.length, `${s.id}/${b.key}`); for (const c of r) assert.equal(typeof c, 'string'); }
          for (const c of b.columns) assert.ok(typeof c.label === 'string' && c.width > 0);
        }
        if (b.type === 'bars') for (const i of b.items) assert.ok(typeof i.label === 'string' && Number.isFinite(i.value));
      }
    }
    for (const t of texts(d)) assert.ok(!/<\/?(?:p|div|span|br|strong|code|table|td|ul|li)\b[^>]*>|&(?:amp|lt|gt|quot|nbsp);/.test(t), `markup in the model: ${t.slice(0, 120)}`);
  }
});

test('profiles: each one writes its own sections in its own order', () => {
  assert.deepEqual(PROFILE_NAMES.slice().sort(), ['auditor', 'cloud-architect', 'consultant', 'executive', 'full', 'it-admin', 'it-management', 'msp', 'security']);
  assert.deepEqual(PROFILES.full.sections, SECTION_IDS);
  for (const name of PROFILE_NAMES) {
    const p = PROFILES[name];
    assert.ok(DETAIL_LEVELS.includes(p.detail));
    assert.ok(p.intro.length > 40 && p.title && p.audience);
    assert.equal(new Set(p.sections).size, p.sections.length, name);
    for (const id of p.sections) assert.ok(SECTION_IDS.includes(id), `${name}: ${id}`);
    assert.equal(p.sections[0], 'overview', name);
    assert.equal(p.sections.at(-1), 'limits', `${name}: every profile ends with what was not verified`);
    // Without an earlier inventory the change section is left out and named as left out.
    const plain = doc({ profile: name });
    assert.deepEqual(ids(plain), p.sections.filter((id) => id !== 'changes'), name);
    assert.deepEqual(plain.omitted.map((o) => o.id), p.sections.includes('changes') ? ['changes'] : []);
    // With one, the list is the profile's, in order.
    const compared = doc({ profile: name, diff, compareLabel: 'baseline.json' });
    assert.deepEqual(ids(compared), p.sections, name);
    assert.equal(compared.detail, p.detail);
    assert.equal(compared.sections[0].blocks[0].text, p.intro, 'the profile sets the tone of the opening');
  }
  assert.deepEqual(PROFILES.executive.sections, ['overview', 'findings', 'cost', 'changes', 'limits']);
  assert.equal(PROFILES.auditor.sections.indexOf('audit-evidence') < PROFILES.auditor.sections.indexOf('access'), true);
  assert.ok(PROFILES.security.sections.includes('access') && !PROFILES.executive.sections.includes('access'));
});

test('selection: --sections gives the order, --exclude removes, and a name that is no section is an error', () => {
  assert.deepEqual(selectSections({ sections: ['limits', 'cost', 'overview'] }).ids, ['limits', 'cost', 'overview']);
  assert.deepEqual(selectSections({ sections: ['cost', 'cost', 'limits'] }).ids, ['cost', 'limits']);
  assert.deepEqual(selectSections({ profile: 'executive', exclude: ['cost', 'changes'] }).ids, ['overview', 'findings', 'limits']);
  assert.match(selectSections({ sections: ['overview', 'nope'] }).problems.join(' '), /Unknown section\(s\): nope/);
  assert.match(selectSections({ exclude: ['<script>'] }).problems.join(' '), /Unknown section/);
  assert.match(selectSections({ profile: 'ceo' }).problems.join(' '), /Unknown documentation profile "ceo"/);
  assert.match(selectSections({ sections: ['cost'], exclude: ['cost'] }).problems.join(' '), /No section is left/);
  assert.match(selectSections({ profile: '__proto__' }).problems.join(' '), /Unknown documentation profile/);
  assert.deepEqual(ids(doc({ sections: ['glossary', 'overview'] })), ['glossary', 'overview']);
  assert.deepEqual(ids(doc({ profile: 'security', exclude: ['network', 'governance'] })), PROFILES.security.sections.filter((id) => !['network', 'governance', 'changes'].includes(id)));
  assert.throws(() => doc({ sections: ['nope'] }), (e) => e.code === 'SA_DOCUMENT_INVALID');
  // A section asked for by name is written even when its data is missing, and says so.
  const asked = doc({ sections: ['changes'] });
  assert.deepEqual(ids(asked), ['changes']);
  assert.match(asked.sections[0].blocks[0].text, /No earlier inventory was supplied, so nothing was compared/);
});

test('detail: summary, standard and full differ in rows and in per-resource detail', () => {
  const rows = (d, id, key) => d.sections.find((s) => s.id === id).blocks.filter((b) => b.type === 'table' && b.key === key);
  const summary = doc({ sections: ['resource-configuration', 'findings', 'inventory-by-group'], detail: 'summary' });
  const standard = doc({ sections: ['resource-configuration', 'findings', 'inventory-by-group'], detail: 'standard' });
  const full = doc({ sections: ['resource-configuration'], detail: 'full' });
  assert.equal(rows(summary, 'resource-configuration', 'type-resources').length, 0);
  assert.ok(rows(standard, 'resource-configuration', 'type-resources').length > 5);
  assert.ok(rows(full, 'resource-configuration', 'properties').length > 5, 'full detail lists properties');
  assert.ok(rows(summary, 'findings', 'reported')[0].rows.length < rows(standard, 'findings', 'reported')[0].rows.length);
  assert.equal(rows(summary, 'inventory-by-group', 'group-resources').length, 0);
  assert.ok(rows(standard, 'inventory-by-group', 'group-resources').length >= 5);
  // A table longer than the level allows is cut and says how many rows there are.
  const cut = doc({ sections: ['dependencies'], detail: 'standard' }, lz).sections[0].blocks.find((b) => b.key === 'links');
  const all = doc({ sections: ['dependencies'], detail: 'full' }, lz).sections[0].blocks.find((b) => b.key === 'links');
  if (all.rows.length > ROW_LIMITS.standard) { assert.equal(cut.rows.length, ROW_LIMITS.standard); assert.equal(cut.total, all.rows.length); }
  const tiny = buildDocument(gov.graph, gov.inventory, { ...OPTS, sections: ['inventory-by-type'], detail: 'summary' }).sections[0].blocks.find((b) => b.key === 'by-type');
  assert.equal(tiny.rows.length, ROW_LIMITS.summary);
  assert.ok(tiny.total > ROW_LIMITS.summary);
  assert.match(documentMarkdown(doc({ sections: ['inventory-by-type'], detail: 'summary' })), /Showing the first 15 of \d+ rows/);
});

// ---------------------------------------------------------------- wording

test('wording: reported and potential are kept apart, and nothing is a certification', () => {
  const d = doc({ profile: 'full', diff });
  const findings = d.sections.find((s) => s.id === 'findings');
  const reported = findings.blocks.find((b) => b.key === 'reported');
  const potential = findings.blocks.find((b) => b.key === 'potential');
  assert.ok(reported.rows.length > 0 && potential.rows.length > 0);
  assert.ok(reported.rows.every((r) => r[3].startsWith('Reported by ')));
  assert.ok(potential.rows.every((r) => r[3].startsWith('Potential: ')));
  const all = texts(d).join('\n');
  assert.match(all, /not a certification of compliance/);
  assert.match(all, /Configured connectivity is not verified reachability/);
  assert.match(all, /a potential saving, not a confirmed one/);
  assert.ok(!/\b(?:is|are|was|were) (?:certified|compliant with (?:ISO|SOC|NIST|SOX|PCI))/i.test(all));
  assert.ok(!/\bguarantee[sd]?\b/i.test(all));
});

test('wording: a part that was not read is said to be not read, never shown as none', () => {
  // The small sample was collected without governance, permissions or cost.
  const d = doc({ profile: 'full' }, vm);
  const text = (id) => d.sections.find((s) => s.id === id).blocks.filter((b) => b.type === 'callout' || b.type === 'para').map((b) => `${b.title ?? ''} ${b.text}`).join('\n');
  assert.match(text('governance'), /not requested, so not shown\. That is not the same as none/);
  assert.match(text('access'), /not requested, so not shown/);
  assert.match(text('cost'), /No amount is shown\. That does not mean nothing was spent/);
  assert.match(text('findings'), /not requested/);
  const cost = d.sections.find((s) => s.id === 'cost');
  assert.equal(cost.blocks.filter((b) => b.type === 'table').length, 0, 'no cost table with zeros');
  const limits = d.sections.find((s) => s.id === 'limits').blocks.filter((b) => b.type === 'list').flatMap((b) => b.items).join('\n');
  assert.match(limits, /not requested|Not requested/i);
  // A part that failed is a warning with the reason, and the document is still written.
  const denied = structuredClone(gov.graph);
  const key = Object.keys(denied.discovery.sections).find((k) => /role|permission/i.test(k));
  denied.discovery.sections[key] = { status: 'denied', message: 'The account may not read role assignments.' };
  denied.permissions = [];
  const access = buildDocument(denied, gov.inventory, { ...OPTS, sections: ['access', 'scope'] });
  const warn = access.sections[0].blocks.find((b) => b.type === 'callout' && b.tone === 'warn');
  assert.match(`${warn.title} ${warn.text}`, /could not be read.*may not read role assignments.*not the same as none/s);
  assert.ok(access.sections[1].blocks.find((b) => b.key === 'gaps').rows.length > 0);
});

test('audit evidence: file name, hash, time, tool and method are stated; the path is never an absolute one', () => {
  const d = doc({ sections: ['audit-evidence'], inventoryPath: 'inventory.json', inventorySha256: 'a'.repeat(64) });
  const facts = new Map(d.sections[0].blocks.find((b) => b.type === 'facts').rows);
  assert.equal(facts.get('Inventory SHA-256'), 'a'.repeat(64));
  assert.equal(facts.get('Inventory file'), 'inventory.json');
  assert.equal(facts.get('Document generated by'), 'SpartanAtlas test');
  assert.equal(facts.get('Retrieved (UTC)'), gov.inventory.retrievedAt);
  assert.equal(facts.get('Changes made to the environment'), 'None. Discovery only reads.');
  assert.ok(d.sections[0].blocks.find((b) => b.key === 'finding-evidence').rows.length > 0);
  assert.equal(new Map(doc({ sections: ['audit-evidence'] }).sections[0].blocks.find((b) => b.type === 'facts').rows).get('Inventory SHA-256'), 'not computed');
});

test('workloads: grouped by the tag named, or by the first well-known tag found; a missing tag is said, not hidden', () => {
  assert.equal(workloadTagOf(gov.graph, 'costCenter'), 'costCenter');
  assert.equal(workloadTagOf({ nodes: [{ details: { tags: { Application: 'shop' } } }] }), 'application');
  assert.equal(workloadTagOf({ nodes: [{ details: { tags: { colour: 'blue' } } }] }), null);
  const by = doc({ sections: ['workloads'], workloadTag: 'owner' }).sections[0];
  const table = by.blocks.find((b) => b.key === 'workloads');
  assert.ok(table.rows.some((r) => r[0] === 'data-team'));
  assert.ok(table.rows.some((r) => /^No "owner" tag$/.test(r[0])), 'resources without the tag are listed');
  assert.equal(table.rows.reduce((n, r) => n + Number(r[1]), 0), gov.graph.nodes.filter((n) => n.status === 'resolved').length, 'no resource is dropped');
  const none = doc({ sections: ['workloads'], workloadTag: null }, { graph: { ...gov.graph, nodes: gov.graph.nodes.map((n) => ({ ...n, details: { ...n.details, tags: {} } })) }, inventory: gov.inventory });
  assert.match(none.sections[0].blocks.find((b) => b.type === 'callout').text, /--app-tag/);
});

test('your own rules: their findings are potential findings and are named as yours, not as a certification', () => {
  const rules = evaluateRules(gov.graph, gov.inventory, loadRules(example('rules', 'example-rules.json')));
  const d = buildDocument(withRuleFindings(gov.graph, rules), gov.inventory, { ...OPTS, sections: ['overview', 'findings'], rules });
  const potential = d.sections[1].blocks.find((b) => b.key === 'potential');
  const own = potential.rows.filter((r) => r[3].includes('Potential: your own rule'));
  assert.equal(own.length, rules.findings.length);
  const reported = d.sections[1].blocks.find((b) => b.key === 'reported');
  assert.ok(reported.rows.every((r) => !r[3].includes('your own rule')));
  assert.match(texts(d).join('\n'), /your organisation's (?:own )?checks.*not a compliance certification/s);
  assert.match(documentHtml(d, OPTS), /Your own rule/);
});

// ---------------------------------------------------------------- hostile data, every renderer

const XSS = '<script>alert("x")</script>';
const IMG = '<img src=x onerror=alert(1)>';
const MD = 'a | b `c` [link](javascript:alert(1)) **bold**';
function hostile() {
  const g = structuredClone(gov.graph);
  const inv = structuredClone(gov.inventory);
  const node = g.nodes.find((n) => n.type === 'microsoft.storage/storageaccounts');
  node.name = `st${XSS}`;
  node.details.tags = { ...(node.details.tags ?? {}), owner: `${IMG}|x`, [`${XSS}key`]: 'v', application: `shop\n# Heading | cell\n<b>bold</b>` };
  for (const n of g.nodes.slice(0, 6)) n.details = { ...n.details, tags: { ...(n.details?.tags ?? {}), application: `shop\n# Heading | cell\n<b>bold</b>` } };
  g.nodes[1].name = MD;
  g.nodes[2].name = '</td></tr></table><h1>out</h1>';
  g.nodes[3].name = '=HYPERLINK("https://example.invalid","x")';
  g.nodes[4].name = 'pipe|name`tick``double\\slash';
  g.groups[0].name = `rg-${IMG}`;
  for (const n of g.nodes) if (n.scope?.group && g.groups[0].members.includes(n.id)) n.scope.group = g.groups[0].name;
  for (const c of g.containers) if (c.kind !== 'group') c.name = `${c.name} ${XSS}`;
  g.findings[0].title = `Finding ${XSS} | ${IMG}`;
  g.findings[0].detail = `Detail\n\n# injected heading\n| a | b |\n|---|---|\n${XSS} https://example.invalid/track?x=1`;
  g.findings[1].title = MD;
  g.findings.push({ ...g.findings[0], id: 'spartanatlas:hostile', source: 'spartanatlas', kind: 'exposure', certainty: 'potential', title: `Potential ${IMG}`, detail: 'password=Sup3r-S3cret-Value-99!' });
  if (g.permissions[0]) { g.permissions[0].principal.name = `Mallory ${XSS}`; g.permissions[0].role = `Owner ${IMG}`; }
  return { graph: g, inventory: inv };
}
const H = hostile();
const hostileDoc = buildDocument(H.graph, H.inventory, { ...OPTS, profile: 'full', diff, workloadTag: 'application', title: `Title ${XSS}`, subtitle: `Sub ${IMG}`, selectionText: `group ${XSS}` });

test('html: hostile names, tags and findings are shown as text; the page has a CSP and no outside reference', () => {
  const html = documentHtml(hostileDoc, { ...OPTS, branding: resolveBranding({ organization: `Org ${XSS}`, classification: `Class ${IMG}` }).branding });
  assert.ok(!/<script/i.test(html), 'no script element at all');
  assert.ok(!/<img src=x/i.test(html));
  assert.ok(!html.includes('<h1>out</h1>'));
  assert.ok(!/<b>bold<\/b>/.test(html));
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), 'no event handler attribute');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal((html.match(/<\/style>/g) ?? []).length, 1);
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">/);
  assert.ok(!/(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html), 'nothing is loaded or linked from a network');
  assert.ok(!/white-space:\s*nowrap/.test(html));
  assert.ok(!html.includes('Sup3r-S3cret-Value-99!'));
  assert.ok(html.includes(GENERATED_WITH));
  // Every link is to a section of the same page.
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) assert.match(m[1], /^#s-[a-z-]+-h$/);
  for (const s of hostileDoc.sections) assert.ok(html.includes(`id="s-${s.id}-h"`), s.id);
});

test('markdown: no raw HTML, no link, no heading and no table row can come from inventory data', () => {
  const md = documentMarkdown(hostileDoc, { ...OPTS, branding: resolveBranding({ organization: `Org ${XSS}`, classification: 'Class | x' }).branding });
  // Outside code spans there is no "<" at all: HTML cannot start.
  const outside = md.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, '');
  assert.ok(!outside.includes('<'), 'a raw "<" outside a code span');
  assert.ok(!/\]\(/.test(outside.replace(/\\\]/g, '')), 'no link syntax');
  assert.ok(!/!\[/.test(outside.replace(/\\\[/g, '')), 'no image syntax');
  assert.ok(!md.includes('Sup3r-S3cret-Value-99!'));
  assert.ok(md.includes(mdText(SECRET_MARK)));
  const lines = md.split('\n');
  // Headings are the document's own: title, contents, sections and their sub-headings.
  const headings = lines.filter((l) => /^#{1,6} /.test(l));
  // A value with a line break and "#" stays inside the line it is on: it never opens a heading of its own.
  assert.ok(!headings.some((l) => /^#{1,6} (?:injected heading|Heading)/.test(l)));
  assert.ok(!lines.some((l) => /^\s*#+\s*(?:injected heading|Heading \\?\|)/.test(l)));
  assert.equal(headings.filter((l) => l.startsWith('# ')).length, 1);
  assert.equal(headings.filter((l) => l.startsWith('## ')).length, hostileDoc.sections.length + 1);
  // Every table row has as many cells as its header: a "|" in a value never adds one.
  const cells = (line) => line.replace(/\\\\/g, '').replace(/\\\|/g, '').split('|').length - 2;
  let width = null;
  let tables = 0;
  lines.forEach((line, i) => {
    if (!line.startsWith('|')) { width = null; return; }
    assert.ok(line.endsWith('|'), `row ${i + 1} is one closed line`);
    if (width === null) { width = cells(line); tables++; assert.match(lines[i + 1] ?? '', /^\| (?:--- \| )*--- \|$/, `table at line ${i + 1} has a rule`); }
    assert.equal(cells(line), width, `line ${i + 1}: ${line.slice(0, 160)}`);
  });
  assert.ok(tables > 30);
  // A value never spans lines, so nothing after a line break can start a block.
  assert.ok(!lines.some((l) => /^\s*(?:<b>|\| a \| b \|$)/.test(l)));
  assert.ok(!/^[-+=] /m.test(outside.replace(/^- .*$/gm, '').replace(/^ +- .*$/gm, '')));
});

test('markdown: text and code escaping', () => {
  assert.equal(mdText('a | b'), 'a \\| b');
  assert.equal(mdText('*x* _y_ `z` [l] ~s~ \\'), '\\*x\\* \\_y\\_ \\`z\\` \\[l\\] \\~s\\~ \\\\');
  assert.equal(mdText('<b>&amp;</b>'), '&lt;b&gt;&amp;amp;&lt;/b&gt;');
  assert.equal(mdText('line one\nline two\r\n\tthree'), 'line one line two three');
  assert.equal(mdText('# not a heading', { start: true }), '\\# not a heading');
  assert.equal(mdText('- not a list', { start: true }), '\\- not a list');
  assert.equal(mdText('1. not a list', { start: true }), '1\\. not a list');
  assert.equal(mdText('=== not a rule', { start: true }), '\\=== not a rule');
  assert.equal(mdText(null), '');
  assert.equal(mdText('a\u0000b\u2028c'), 'a b c');
  // What a viewer could link on its own is written as code.
  assert.equal(mdText('https://example.invalid/a?b=1'), '`https://example.invalid/a?b=1`');
  assert.equal(mdText('see www.example.invalid'), '`see www.example.invalid`');
  assert.equal(mdText('ada@example.invalid'), '`ada@example.invalid`');
  assert.equal(mdText('javascript:alert(1)'), '`javascript:alert(1)`');
  // A code span is fenced with more backticks than the value holds, and "|" is escaped in a cell.
  assert.equal(mdCode('a`b'), '``a`b``');
  assert.equal(mdCode('``x``'), '``` ``x`` ```');
  assert.equal(mdCode('a|b', { cell: true }), '`a\\|b`');
  assert.equal(mdCode('a\nb'), '`a b`');
  assert.equal(mdCode(''), '');
  assert.equal(mdText('https://x.invalid/`|', { cell: true }), '``https://x.invalid/`\\|``');
  assert.equal(mdCode('`a'), '`` `a ``');
});

test('docx: the package unzips, every part is well-formed XML, and hostile data is text', () => {
  const buffer = documentDocx(hostileDoc, { ...OPTS, branding: resolveBranding({ organization: `Org ${XSS}`, classification: `Class ${IMG}` }).branding });
  const parts = docxParts(buffer);
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/footer1.xml']) assert.ok(parts.has(name), name);
  for (const [name, data] of parts) if (/\.(xml|rels)$/.test(name)) assertWellFormed(data.toString('utf8'), name);
  const xml = docxText(buffer);
  assert.ok(!/<script|<img\b|<h1>/i.test(xml));
  assert.ok(xml.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(!xml.includes('Sup3r-S3cret-Value-99!'));
  // Only this package's own relationship targets: nothing external.
  for (const [name, data] of parts) if (name.endsWith('.rels')) assert.ok(!/TargetMode="External"/.test(data.toString('utf8')), name);
  // Every section starts with its heading; later sections start a new page.
  const d = doc({ profile: 'executive' });
  const plain = docxText(documentDocx(d, OPTS));
  assert.equal((plain.match(/<w:pageBreakBefore\/>/g) ?? []).length, d.sections.length - 1);
  assert.equal((docxText(documentDocx(d, { ...OPTS, pageBreaks: 'none' })).match(/<w:pageBreakBefore\/>/g) ?? []).length, 0);
  assert.equal((docxText(documentDocx(d, { ...OPTS, pageBreaks: 'none', breakBefore: ['cost'] })).match(/<w:pageBreakBefore\/>/g) ?? []).length, 1);
  for (const s of d.sections) assert.ok(plain.includes(`>${s.title}</w:t>`), s.title);
  // The same model gives the same bytes.
  assert.deepEqual(documentDocx(d, OPTS), documentDocx(d, OPTS));
});

test('docx: LibreOffice opens the document and converts it (set SPARTANATLAS_TEST_SOFFICE=1 to run)', { skip: process.env.SPARTANATLAS_TEST_SOFFICE !== '1' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-docx-'));
  try {
    writeFileSync(join(dir, 'doc.docx'), documentDocx(hostileDoc, OPTS));
    const res = spawnSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', dir, join(dir, 'doc.docx')], { encoding: 'utf8', timeout: 120000 });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(readFileSync(join(dir, 'doc.pdf')).subarray(0, 5).toString('latin1') === '%PDF-');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('html: page breaks follow the layout asked for', () => {
  const d = doc({ profile: 'executive' });
  const count = (html) => (html.match(/<section class="block doc newpage"/g) ?? []).length;
  assert.equal(count(documentHtml(d, OPTS)), d.sections.length - 1);
  assert.equal(count(documentHtml(d, { ...OPTS, pageBreaks: 'none' })), 0);
  assert.equal(count(documentHtml(d, { ...OPTS, pageBreaks: 'none', breakBefore: ['cost'] })), 1);
  assert.equal(count(documentHtml(d, { ...OPTS, noBreakBefore: ['cost'] })), d.sections.length - 2);
  const html = documentHtml(doc({ profile: 'executive' }), OPTS);
  assert.match(html, /Left out: Changes since the previous inventory \(no earlier inventory was supplied \(--compare\)\)/);
});

// ---------------------------------------------------------------- templates

const tpl = (o = {}) => ({ schema: TEMPLATE_SCHEMA, ...o });
const tplProblems = (v) => validateTemplate(v).problems.join('\n');

test('templates: the examples are valid and shape the document', () => {
  const dir = join(ROOT, 'examples', 'templates');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 3);
  for (const f of files) {
    const t = loadTemplate(join(dir, f));
    assert.ok(t.sections.length > 0, f);
    const d = doc({ profile: t.profile ?? 'full', sections: t.sections, detail: t.detail ?? undefined, title: t.title ?? undefined, subtitle: t.subtitle ?? undefined, overrides: t.overrides, diff });
    assert.deepEqual(ids(d), t.sections, f);
    // Every table a template names exists in the section it names it for.
    const keys = blockKeys(d);
    for (const [id, o] of Object.entries(t.overrides)) for (const k of o.tables ?? []) assert.ok(keys[id].includes(k), `${f}: ${id} has no table "${k}" (it has ${doc({ sections: [id], diff, detail: t.detail ?? undefined }).sections[0].blocks.filter((b) => b.key).map((b) => b.key).join(', ')})`);
  }
  const t = loadTemplate(join(dir, 'security-review.json'));
  const d = doc({ profile: t.profile, sections: t.sections, title: t.title, overrides: t.overrides, diff });
  assert.equal(d.title, 'Quarterly security review');
  const findings = d.sections.find((s) => s.id === 'findings');
  assert.equal(findings.title, 'Findings to review this quarter');
  assert.match(findings.blocks[0].text, /^Start here\./);
  const access = d.sections.find((s) => s.id === 'access');
  assert.deepEqual([...new Set(access.blocks.filter((b) => b.key).map((b) => b.key))].sort(), ['access-counts', 'by-scope', 'inherited', 'role-assignments']);
  assert.deepEqual(t.breakBefore, ['network']);
  assert.equal(t.classification, 'Internal - security team');
});

test('templates: validation is strict and says where the problem is', () => {
  assert.deepEqual(validateTemplate(tpl({ sections: ['overview'] })).problems, []);
  assert.match(tplProblems(null), /must be a JSON object/);
  assert.match(tplProblems([]), /must be a JSON object/);
  assert.match(tplProblems({ sections: ['overview'] }), /schema: must be "spartanatlas\.document-template\/v1"/);
  assert.match(tplProblems(tpl({ sektions: ['overview'] })), /sektions: is not a known setting/);
  assert.match(tplProblems(tpl({ sections: [] })), /sections: must be a list with at least one section/);
  assert.match(tplProblems(tpl({ sections: 'overview' })), /sections: must be a list/);
  assert.match(tplProblems(tpl({ sections: ['overview', 'nope'] })), /sections\[1\]: is not a section/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'nope' }] })), /sections\[0\]\.id: is not a section/);
  assert.match(tplProblems(tpl({ sections: [42] })), /sections\[0\]: must be a section id/);
  assert.match(tplProblems(tpl({ sections: ['cost', { id: 'cost' }] })), /sections\[1\]: the section "cost" is listed twice/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', colour: 'red' }] })), /sections\[0\]\.colour: is not a known setting/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', title: '' }] })), /sections\[0\]\.title: must be a non-empty text value/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', intro: 'x'.repeat(TEMPLATE_LIMITS.intro + 1) }] })), /sections\[0\]\.intro: is longer than 4000 characters/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', intro: 'a\u0000b' }] })), /control characters/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', tables: 'all' }] })), /sections\[0\]\.tables: must be a list of table names/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', tables: ['<script>'] }] })), /sections\[0\]\.tables/);
  assert.match(tplProblems(tpl({ sections: [{ id: 'cost', pageBreakBefore: 'yes' }] })), /pageBreakBefore: must be true or false/);
  assert.match(tplProblems(tpl({ profile: 'ceo' })), /profile: must be one of: full, it-admin/);
  assert.match(tplProblems(tpl({ detail: 'everything' })), /detail: must be one of: summary, standard, full/);
  assert.match(tplProblems(tpl({ pageBreaks: 'always' })), /pageBreaks: must be one of: sections, none/);
  assert.match(tplProblems(tpl({ title: 42 })), /title: must be a non-empty text value/);
  assert.match(tplProblems(tpl({ title: 'two\nlines' })), /title: must not contain control characters/);
  assert.match(tplProblems(tpl({ classification: 'x'.repeat(200) })), /classification: is longer than/);
  assert.match(tplProblems(tpl({ sections: Array.from({ length: TEMPLATE_LIMITS.sections + 1 }, () => 'cost') })), /sections: holds more than/);
  // Several problems are all reported at once.
  assert.equal(validateTemplate(tpl({ profile: 'x', detail: 'y', sections: ['z'] })).problems.length, 3);
  assert.equal(validateTemplate(tpl({ profile: 'x' })).template, null);
  // Nothing in a template reaches a prototype.
  validateTemplate(JSON.parse('{"schema":"spartanatlas.document-template/v1","__proto__":{"polluted":1},"sections":[{"id":"cost","__proto__":{"polluted":1}}]}'));
  assert.equal({}.polluted, undefined);
});

test('templates: files that are missing, too large or not JSON are refused without showing their content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-tpl-'));
  try {
    const write = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
    assert.throws(() => loadTemplate(join(dir, 'missing.json')), (e) => e instanceof TemplateError && e.code === 'SA_TEMPLATE_INVALID' && /not found/.test(e.message));
    assert.throws(() => loadTemplate(dir), (e) => e instanceof TemplateError && /is not a file/.test(e.message));
    assert.throws(() => loadTemplate(write('bad.json', '{ "schema": PRIVATE-TEXT-551 ')), (e) => e instanceof TemplateError && /not valid JSON/.test(e.message) && !e.message.includes('PRIVATE-TEXT-551'));
    assert.throws(() => loadTemplate(write('big.json', ' '.repeat(TEMPLATE_LIMITS.fileBytes + 1))), (e) => /too large/.test(e.message));
    assert.throws(() => loadTemplate(write('wrong.json', JSON.stringify(tpl({ sections: ['nope'] })))), (e) => e.problems.length === 1 && /sections\[0\]/.test(e.message));
    assert.equal(loadTemplate(write('ok.json', `\ufeff${JSON.stringify(tpl({ name: 'mine', sections: ['overview', { id: 'limits', intro: 'Line one\nline two' }] }))}`)).overrides.limits.intro, 'Line one line two');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('templates: title and intro text are plain text in every format', () => {
  const overrides = { overview: { title: `Overview ${XSS}`, intro: `Intro ${IMG} **bold** | pipe\n# heading` } };
  const d = doc({ sections: ['overview'], overrides, title: `T ${XSS}` });
  const html = documentHtml(d, OPTS);
  assert.ok(!/<script|<img src=x/i.test(html));
  assert.ok(html.includes('Intro &lt;img src=x onerror=alert(1)&gt; **bold**'));
  const md = documentMarkdown(d, OPTS);
  assert.ok(md.includes('Intro &lt;img src=x onerror=alert(1)&gt; \\*\\*bold\\*\\* \\| pipe # heading'));
  assert.ok(md.includes('## Overview &lt;script&gt;'));
  const xml = docxText(documentDocx(d, OPTS));
  assert.ok(xml.includes('Intro &lt;img src=x onerror=alert(1)&gt;'));
  assertWellFormed(xml, 'document.xml');
});

// ---------------------------------------------------------------- another provider

const P = 'examplecloud';
const ev = (field, line) => [{ source: 'src-1', field, pointer: `/${field}`, line }];
const nid = (path) => `${P}:${path}`;
function exampleGraph() {
  const node = (path, type, typeLabel, category, name, account, group, extra = {}) => ({ id: nid(path), provider: P, nativeId: path, type, typeLabel, category, name, status: 'resolved', scope: { account, group, region: 'north-1' }, details: { tags: { application: 'orders' } }, evidence: ev('id', 3), ...extra });
  const nodes = [
    node('/acct-100/orders/instance/web-1', 'examplecloud.compute/instance', 'Instance', 'compute', 'web-1', 'acct-100', 'orders'),
    node('/acct-100/orders/network/net-1', 'examplecloud.net/network', 'Network', 'network', 'net-1', 'acct-100', 'orders', { role: 'network', details: { addressSpace: '10.0.0.0/16' } }),
    node('/acct-100/orders/network/net-1/segment/front', 'examplecloud.net/segment', 'Segment', 'network', 'front', 'acct-100', 'orders', { role: 'subnet', details: { addressPrefix: '10.0.1.0/24' } }),
    node('/acct-100/orders/address/ip-1', 'examplecloud.net/address', 'Public address', 'network', 'ip-1', 'acct-100', 'orders', { role: 'public-address' }),
    node('/acct-200/shared/bucket/logs', 'examplecloud.storage/bucket', 'Bucket', 'storage', 'logs', 'acct-200', 'shared'),
    { id: nid('/acct-300/elsewhere/queue/q-1'), provider: P, nativeId: '/acct-300/elsewhere/queue/q-1', type: 'examplecloud.msg/queue', typeLabel: 'Queue', category: 'integration', name: 'q-1', status: 'unresolved', scope: { account: 'acct-300', group: 'elsewhere', region: null }, details: {}, evidence: [] },
  ];
  const edge = (from, kind, to, extra = {}) => ({ id: `${nid(from)}|${kind}|${nid(to)}`, from: nid(from), to: nid(to), kind, derivation: 'reference', evidence: ev(`links.${kind}`, 9), ...extra });
  const edges = [
    edge('/acct-100/orders/network/net-1', 'contains', '/acct-100/orders/network/net-1/segment/front'),
    edge('/acct-100/orders/instance/web-1', 'subnet', '/acct-100/orders/network/net-1/segment/front'),
    edge('/acct-100/orders/instance/web-1', 'public-ip', '/acct-100/orders/address/ip-1'),
    edge('/acct-100/orders/instance/web-1', 'writes-to', '/acct-200/shared/bucket/logs'),
    edge('/acct-100/orders/instance/web-1', 'sends-to', '/acct-300/elsewhere/queue/q-1', { derivation: 'inferred', reason: 'The name of the queue appears in a setting.' }),
  ];
  const groups = [
    { id: nid('/acct-100/orders'), kind: 'project', provider: P, name: 'orders', account: 'acct-100', members: nodes.filter((n) => n.scope.group === 'orders').map((n) => n.id), evidence: ev('group', 4) },
    { id: nid('/acct-200/shared'), kind: 'project', provider: P, name: 'shared', account: 'acct-200', members: nodes.filter((n) => n.scope.group === 'shared').map((n) => n.id), evidence: ev('group', 5) },
  ];
  const containers = [
    { id: nid('/org/east'), kind: 'management-group', provider: P, nativeId: '/org/east', name: 'East division', parent: null, evidence: ev('containers', 2) },
    { id: nid('/acct-100'), kind: 'account', provider: P, nativeId: '/acct-100', name: 'Ledger', parent: nid('/org/east'), evidence: ev('containers', 2) },
    { id: nid('/acct-200'), kind: 'account', provider: P, nativeId: '/acct-200', name: 'Commons', parent: nid('/org/east'), evidence: ev('containers', 2) },
    { id: nid('/acct-100/orders'), kind: 'group', provider: P, nativeId: '/acct-100/orders', name: 'orders', parent: nid('/acct-100'), region: 'north-1', evidence: ev('containers', 2) },
    { id: nid('/acct-200/shared'), kind: 'group', provider: P, nativeId: '/acct-200/shared', name: 'shared', parent: nid('/acct-200'), region: 'north-1', evidence: ev('containers', 2) },
  ];
  const findings = [
    { id: 'cloudwatcher:1', node: nid('/acct-100/orders/instance/web-1'), target: '/acct-100/orders/instance/web-1', source: 'cloudwatcher', kind: 'recommendation', category: 'Cost', categoryKey: 'cost', severity: 'medium', certainty: 'reported', title: 'Instance is larger than its load needs', detail: 'A smaller size would do.', evidence: ev('findings[0]', 20) },
    { id: 'cloudwatcher:2', node: nid('/acct-200/shared/bucket/logs'), target: '/acct-200/shared/bucket/logs', source: 'cloudwatcher', kind: 'security', category: 'Security', categoryKey: 'security', severity: 'high', certainty: 'reported', title: 'Bucket allows public reads', detail: '', evidence: ev('findings[1]', 24) },
    { id: 'spartanatlas:public-address:web-1', node: nid('/acct-100/orders/instance/web-1'), target: '/acct-100/orders/instance/web-1', source: 'spartanatlas', kind: 'exposure', check: 'public-address', category: 'Public address', severity: 'low', certainty: 'potential', title: 'Instance has a public address', detail: 'It may be reachable from outside.', evidence: ev('resources[0]', 3) },
  ];
  const permissions = [
    { id: 'role:1', principal: { id: 'p-0001', type: 'User', name: 'Ada Example' }, role: 'owner', scope: { id: nid('/acct-100'), nativeId: '/acct-100', kind: 'account' }, evidence: ev('permissions[0]', 30) },
    { id: 'role:2', principal: { id: 'p-0002', type: 'Group' }, role: 'reader', scope: { id: nid('/acct-200/shared'), nativeId: '/acct-200/shared', kind: 'group' }, evidence: ev('permissions[1]', 33) },
  ];
  return {
    format: GRAPH_FORMAT,
    sources: [{ id: 'src-1', provider: P, kind: 'fixture', path: 'examplecloud.json', retrievedAt: '2026-12-05T00:00:00Z', scope: { container: '/org/east', accounts: [{ id: 'acct-100', name: 'Ledger' }, { id: 'acct-200', name: 'Commons' }] } }],
    nodes, edges, groups, containers, findings, permissions,
    discovery: { sections: { resources: { status: 'ok', count: nodes.length }, containers: { status: 'ok', count: containers.length }, findings: { status: 'ok', count: 3 }, permissions: { status: 'ok', count: permissions.length } } },
  };
}
const PROVIDER_WORDS = [/\bazure/i, /subscription/i, /resource[ -]?groups?/i, /management[ -]?groups?/i, /\btenant/i, /\badvisor\b/i, /defender/i, /\bentra\b/i, /microsoft/i, /secure score/i, /\bARM\b/, /\bvnet\b/i, /\bNSG\b/];

test('another provider: a graph of "examplecloud" becomes a document in neutral words, in every format', () => {
  const graph = exampleGraph();
  const inventory = { format: 'spartanatlas.examplecloud-inventory/v1', retrievedAt: '2026-12-05T00:00:00Z', source: 'fixture' };
  const d = buildDocument(graph, inventory, { ...OPTS, profile: 'full', workloadTag: 'application' });
  assert.deepEqual(ids(d), SECTION_IDS.filter((id) => id !== 'changes'));
  const html = documentHtml(d, OPTS);
  const md = documentMarkdown(d, OPTS);
  const xml = docxText(documentDocx(d, OPTS));
  const model = texts(d).join('\n');
  for (const [name, text] of [['model', model], ['html body', html.slice(html.indexOf('<body')).replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/g, '')], ['markdown', md], ['docx', xml.replace(/xmlns:[a-z0-9]+="[^"]*"/g, '').replace(/schemas\.microsoft\.com[^"]*/g, '')]]) {
    for (const word of PROVIDER_WORDS) { const hit = word.exec(text); assert.equal(hit, null, `${name}: ${word} in "${hit ? text.slice(Math.max(0, hit.index - 60), hit.index + 60) : ''}"`); }
  }
  // The neutral words and the provider's own names are there.
  assert.match(model, /2 accounts/);
  assert.match(model, /East division/);
  assert.match(model, /Ada Example/);
  assert.match(model, /Bucket allows public reads/);
  assert.match(md, /## Resource inventory by group/);
  assert.match(model, /10\.0\.1\.0\/24/);
  const every = PROFILE_NAMES.map((p) => buildDocument(graph, inventory, { ...OPTS, profile: p }));
  assert.ok(every.every((x) => x.sections.length >= 4));
});

// ---------------------------------------------------------------- command line

const out = mkdtempSync(join(tmpdir(), 'sa-document-'));
test.after(() => rmSync(out, { recursive: true, force: true }));
const cli = (args, env = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: ROOT, env: { ...process.env, SPARTANATLAS_CONFIG: '', ...env } });

test('command line: document --list names every section and profile; the help names the command', () => {
  const res = cli(['document', '--list']);
  assert.equal(res.status, 0, res.stderr);
  for (const id of SECTION_IDS) assert.ok(res.stdout.includes(`  ${id} `), id);
  for (const name of PROFILE_NAMES) assert.ok(res.stdout.includes(`  ${name}  `), name);
  const help = cli(['--help']).stdout;
  for (const text of ['spartanatlas document <inventory.json>', '--profile <name>', '--sections a,b,c', '--exclude x,y', '--format pdf,html,docx,md|all', '--compare <earlier.json>', '--template <file.json>', 'spartanatlas document --list', '--logo <png|jpg|gif|svg file>', '--organization <name>', '--accent <#rrggbb>', '--classification <text>', '--rules <file.json>']) assert.ok(help.includes(text), text);
});

test('command line: document writes HTML, Word and Markdown by default, named from the inventory and the profile', () => {
  const dir = join(out, 'default');
  const res = cli(['document', GOV, '--profile', 'security', '--out', dir, '--compare', example('azure-governance', 'baseline.json')]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(readdirSync(dir).sort(), ['inventory-security-document.docx', 'inventory-security-document.html', 'inventory-security-document.md']);
  assert.match(res.stdout, /profile security \(Security teams\), standard detail, 10 sections: overview, scope, how-to-read, access, governance, findings, network, orphaned, changes, limits/);
  assert.match(res.stdout, /The files stay on this computer/);
  const html = readFileSync(join(dir, 'inventory-security-document.html'), 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /Changes since the previous inventory/);
  const md = readFileSync(join(dir, 'inventory-security-document.md'), 'utf8');
  assert.match(md, /^# Security documentation: /);
  assert.match(md, /\| Inventory SHA-256 \|/.test(md) ? /./ : /## Limits and unverified items/);
  assertWellFormed(docxText(readFileSync(join(dir, 'inventory-security-document.docx'))), 'document.xml');
});

test('command line: sections, exclusion, detail, formats and selection are honoured', () => {
  const dir = join(out, 'picked');
  const res = cli(['document', GOV, '--sections', 'audit-evidence,cost,overview', '--exclude', 'cost', '--detail', 'summary', '--format', 'md', '--out', dir, '--group', 'rg-prod-web']);
  assert.equal(res.status, 0, res.stderr);
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^inventory-rg-prod-web-custom-audit-evidence-overview-[0-9a-f]{6}-document\.md$/);
  const md = readFileSync(join(dir, files[0]), 'utf8');
  assert.deepEqual(md.split('\n').filter((l) => l.startsWith('## ')), ['## Contents', '## Audit evidence', '## Environment overview']);
  assert.match(md, /\| Inventory SHA-256 \| [0-9a-f]{64} \|/);
  assert.match(md, /rg-prod-web/);
  assert.match(res.stdout, /summary detail, 2 sections: audit-evidence, overview/);
});

test('command line: a template sets title, order, classification and layout; options still win', () => {
  const dir = join(out, 'template');
  const res = cli(['document', GOV, '--template', join('examples', 'templates', 'board-summary.json'), '--format', 'html,md', '--out', dir]);
  assert.equal(res.status, 0, res.stderr);
  const html = readFileSync(join(dir, 'inventory-board-summary-document.html'), 'utf8');
  assert.match(html, /<h1[^>]*>Cloud estate summary<\/h1>/);
  assert.ok(!html.includes('class="block doc newpage"'), 'pageBreaks: none');
  assert.match(res.stdout, /4 sections: overview, cost, findings, limits/);
  const sec = cli(['document', GOV, '--template', join('examples', 'templates', 'security-review.json'), '--format', 'html', '--out', dir, '--classification', 'From the option']);
  assert.equal(sec.status, 0, sec.stderr);
  const page = readFileSync(join(dir, 'inventory-security-review-document.html'), 'utf8');
  assert.ok(page.includes('From the option') && !page.includes('Internal - security team'));
  const own = cli(['document', GOV, '--template', join('examples', 'templates', 'security-review.json'), '--format', 'md', '--out', dir]);
  assert.match(readFileSync(join(dir, 'inventory-security-review-document.md'), 'utf8'), /\| Classification \| Internal - security team \|/);
  assert.equal(own.status, 0);
});

test('command line: mistakes stop before anything is written, with a message that says what to use', () => {
  const dir = join(out, 'mistakes');
  const fails = (args, pattern, status = 1) => { const res = cli(['document', ...args, '--out', dir]); assert.equal(res.status, status, `${args.join(' ')}: ${res.stderr}`); assert.match(res.stderr, pattern); assert.ok(!existsSync(dir), args.join(' ')); };
  fails([], /needs an inventory file/);
  fails([GOV, '--profile', 'ceo'], /--profile must be one of: full, it-admin, it-management, cloud-architect, security, auditor, executive, msp, consultant/);
  fails([GOV, '--sections', 'overview,nope'], /Not a section: nope\. Sections: overview, scope/);
  fails([GOV, '--exclude', 'nope'], /Not a section: nope/);
  fails([GOV, '--format', 'odt'], /--format must be html, pdf, docx, md or all/);
  fails([GOV, '--detail', 'huge'], /--detail must be one of: summary, standard, full/);
  fails([GOV, '--compare', join(out, 'absent.json')], /Inventory to compare with not found/);
  fails([GOV, '--template', join(out, 'absent.json')], /Document template not found/, 2);
  const bad = join(out, 'bad-template.json');
  writeFileSync(bad, JSON.stringify(tpl({ sections: ['overview', { id: 'cost', tables: 'x' }], profile: 'nope' })));
  fails([GOV, '--template', bad], /is not a valid document template[\s\S]*profile: must be one of[\s\S]*sections\[1\]\.tables/, 2);
  fails([GOV, '--sections', 'cost', '--exclude', 'cost'], /No section is left to write/);
  fails([GOV, '--rules', join(out, 'absent-rules.json')], /not found/i, 2);
});

test('command line: a PDF asked for by name needs a browser; as part of "all" its absence is only reported', () => {
  const noBrowser = { SPARTANATLAS_BROWSER: join(out, 'no-such-browser') };
  const byName = cli(['document', GOV, '--profile', 'executive', '--format', 'pdf', '--out', join(out, 'pdf-named')], noBrowser);
  assert.equal(byName.status, 4, byName.stderr);
  assert.match(byName.stdout, /PDF not written: No Chrome, Edge or Chromium found/);
  assert.match(byName.stdout, /The HTML it would be printed from is /);
  const all = cli(['document', GOV, '--profile', 'executive', '--format', 'all', '--out', join(out, 'pdf-all')], noBrowser);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /PDF not written/);
  assert.deepEqual(readdirSync(join(out, 'pdf-all')).sort(), ['inventory-executive-document.docx', 'inventory-executive-document.html', 'inventory-executive-document.md']);
});

test('command line: rules and branding reach the document', () => {
  const dir = join(out, 'rules');
  const res = cli(['document', GOV, '--sections', 'findings', '--format', 'md', '--out', dir, '--rules', join('examples', 'rules', 'example-rules.json'), '--rule-set', 'storage', '--organization', 'Contoso Managed Services']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /your own rules \(Contoso Outfitters house rules \(fictional example\)\): 3 rule\(s\), 1 potential finding\(s\); not a compliance certification/);
  // One section is not the full profile (CR-08): the file is named by what it holds.
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.replace(/-[0-9a-f]{6}-document/, '-HASH-document')), ['inventory-custom-findings-HASH-document.md']);
  const md = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.md'))), 'utf8');
  assert.match(md, /Storage account allows public access to blobs/);
  assert.match(md, /Potential: your own rule/);
  assert.match(md, /\| Organisation \| Contoso Managed Services \|/);
  assert.match(md, /Generated with SpartanAtlas/);
});

test('existing commands are unchanged: report --type still writes its report', () => {
  const pdf = join(out, 'report', 'summary.pdf');
  const res = cli(['report', GOV, '--type', 'summary', '--html-only', '--out', pdf]);
  assert.equal(res.status, 0, res.stderr);
  const html = readFileSync(join(out, 'report', 'summary.html'), 'utf8');
  assert.ok(html.includes('<span class="brand-name">SpartanAtlas</span>'));
  assert.ok(!html.includes(GENERATED_WITH));
});

// CR-08: a document with chosen sections is not the profile, is named by its contents and replaces nothing else.
test('command line: --sections and --exclude give a custom document that never claims to be a profile or overwrites one', () => {
  const dir = join(out, 'cr08');
  const run = (...args) => { const r = cli(['document', GOV, '--format', 'md', '--out', dir, ...args]); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const fullOut = run();
  assert.match(fullOut, /profile full \(Everything, for the record\)/);
  const fullBytes = readFileSync(join(dir, 'inventory-full-document.md'));
  const one = run('--sections', 'overview');
  assert.match(one, /custom selection \(1 of 20 sections\), full detail, 1 sections: overview/);
  assert.ok(!/profile full/.test(one));
  run('--sections', 'overview,findings');
  run('--sections', 'overview', '--detail', 'summary');
  run('--profile', 'security', '--exclude', 'network');
  run('--profile', 'security');
  const files = readdirSync(dir).sort();
  assert.equal(files.length, 6, files.join(', '));
  assert.deepEqual(files.map((f) => f.replace(/-[0-9a-f]{6}-document/, '-HASH-document')), [
    'inventory-custom-overview-HASH-document.md', 'inventory-custom-overview-HASH-document.md', 'inventory-custom-overview-and-8-more-HASH-document.md',
    'inventory-custom-overview-findings-HASH-document.md', 'inventory-full-document.md', 'inventory-security-document.md']);
  assert.deepEqual(readFileSync(join(dir, 'inventory-full-document.md')), fullBytes, 'the full document is still the full document');
  for (const f of files.filter((x) => x.includes('-custom-'))) {
    const md = readFileSync(join(dir, f), 'utf8');
    assert.match(md, /^# Technical documentation, selected sections: /, f);
    assert.match(md, /\| Sections \| custom selection \(\d+ of 20 sections\): overview/, f);
    assert.ok(!/\| Profile \|/.test(md), f);
    for (const p of Object.values(PROFILES)) assert.ok(!md.includes(p.intro), `${f}: no profile opening`);
    assert.ok(!md.includes('Everything, for the record') && !md.includes('Security teams'), f);
  }
  // Running the same selection again replaces only its own file.
  run('--sections', 'overview');
  assert.equal(readdirSync(dir).length, 6);
  // The model: the profile's own list is not custom; a section left out for missing data does not make it custom.
  assert.equal(doc({ profile: 'security' }).custom, null);
  assert.deepEqual(doc({ profile: 'security', exclude: ['network'] }).custom, { sections: 8, of: SECTION_IDS.length, template: null });
  assert.equal(doc({ sections: ['overview'] }).sections[0].blocks.some((b) => b.text === PROFILES.full.intro), false);
});
