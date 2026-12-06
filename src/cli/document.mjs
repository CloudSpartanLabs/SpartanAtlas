// `spartanatlas document`: automated technical documentation of an inventory, built
// from named sections and written as HTML, PDF, Word and Markdown. Everything is
// read from the inventory file on this computer; nothing is sent anywhere.

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, relative, basename, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { load } from './commands.mjs';
import { profileOf } from '../providers/registry.mjs';
import { compareSnapshots } from '../analysis/diff.mjs';
import { SECTIONS, PROFILES, PROFILE_NAMES, SECTION_IDS, DETAIL_LEVELS, buildDocument, blockKeys, selectSections } from '../report/sections.mjs';
import { documentHtml, documentDocx } from '../report/document.mjs';
import { documentMarkdown } from '../export/markdown.mjs';
import { loadTemplate, TemplateError, TEMPLATE_SCHEMA } from '../report/document-template.mjs';
import { activeBranding } from '../report/branding.mjs';
import { scopeText } from '../report/shell.mjs';
import { printToPdf } from '../report/pdf.mjs';

export const DOCUMENT_FORMATS = ['html', 'pdf', 'docx', 'md'];
/** Written when --format is left out. PDF needs a local browser, so it is asked for by name or with "all". */
export const DEFAULT_DOCUMENT_FORMATS = ['html', 'docx', 'md'];

export const DOCUMENT_USAGE = `  spartanatlas document <inventory.json> [--profile <name>] [--sections a,b,c] [--exclude x,y] [--format pdf,html,docx,md|all] [--out <folder>]
                        [--detail summary|standard|full] [--compare <earlier.json>] [--template <file.json>] [--app-tag <tagName>] [--rules <file.json>] [--rule-set <name>]
                        [--logo <png|jpg|gif|svg file>] [--organization <name>] [--accent <#rrggbb>] [--classification <text>]
  spartanatlas document --list`;

const posix = (p) => p.split(sep).join('/');
const shown = (p) => { const rel = posix(relative(process.cwd(), p)); return rel.startsWith('..') ? posix(p) : rel || basename(p); };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const print = (lines) => process.stdout.write(`${lines.join('\n')}\n`);
const csv = (v) => String(v).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

/** `document --list`: the sections and the profiles, as text. */
export function listText() {
  const pad = Math.max(...SECTION_IDS.map((id) => id.length)) + 2;
  return [
    'Sections (use with --sections and --exclude, and in templates):',
    ...SECTIONS.map((s) => `  ${s.id.padEnd(pad)}${s.about}  [${s.audience.join(', ')}]`),
    '',
    'Profiles (use with --profile):',
    ...PROFILE_NAMES.flatMap((name) => [`  ${name}  ${PROFILES[name].audience}, ${PROFILES[name].detail} detail`, `      ${PROFILES[name].sections.join(', ')}`]),
    '',
    `Detail levels: ${DETAIL_LEVELS.join(', ')}. Formats: ${DOCUMENT_FORMATS.join(', ')} (all = every format).`,
    `Templates: a JSON file with "schema": "${TEMPLATE_SCHEMA}"; see docs/documentation.md and examples/templates/.`,
  ].join('\n');
}

export function document(ctx, [inventoryPath], values) {
  if (values.list) return print([listText()]);
  if (!inventoryPath) ctx.fail('document needs an inventory file. See: spartanatlas document --list');

  // Check every option before reading the inventory, so a mistyped one stops at once.
  let template = null;
  if (values.template) {
    try { template = loadTemplate(resolve(values.template), { shown: values.template }); } catch (err) { if (err instanceof TemplateError) ctx.fail(err.message, 2); throw err; }
  }
  const profile = values.profile ?? template?.profile ?? 'full';
  if (!Object.hasOwn(PROFILES, profile)) ctx.fail(`--profile must be one of: ${PROFILE_NAMES.join(', ')}.`);
  const detail = values.detail === 'overview' ? 'summary' : values.detail ?? template?.detail ?? undefined;
  if (detail !== undefined && !DETAIL_LEVELS.includes(detail)) ctx.fail(`--detail must be one of: ${DETAIL_LEVELS.join(', ')}.`);
  const sections = values.sections ? csv(values.sections) : template?.sections ?? null;
  const exclude = values.exclude ? csv(values.exclude) : [];
  const unknown = [...(sections ?? []), ...exclude].filter((id) => !SECTION_IDS.includes(id));
  if (unknown.length) ctx.fail(`Not a section: ${[...new Set(unknown)].join(', ')}. Sections: ${SECTION_IDS.join(', ')}.`);
  const asked = values.format ? csv(values.format) : DEFAULT_DOCUMENT_FORMATS;
  const formats = [...new Set(asked.flatMap((f) => (f === 'all' ? DOCUMENT_FORMATS : f === 'word' ? ['docx'] : f === 'markdown' ? ['md'] : [f])))];
  const badFormats = formats.filter((f) => !DOCUMENT_FORMATS.includes(f));
  if (badFormats.length) ctx.fail(`--format must be ${DOCUMENT_FORMATS.join(', ')} or all (comma-separated). Not recognized: ${badFormats.join(', ')}.`);
  // A PDF asked for by name must be written; as part of "all" a missing browser is only reported.
  const pdfOptional = !asked.includes('pdf');
  if (values.compare !== undefined && !existsSync(resolve(values.compare))) ctx.fail(`Inventory to compare with not found: ${values.compare}`);
  if (values['app-tag'] !== undefined && (!values['app-tag'].trim() || values['app-tag'].length > 256)) ctx.fail('--app-tag needs the name of a tag (at most 256 characters).');

  const loaded = load(ctx, inventoryPath, values, 'document');
  const { graph, full, inventory, selection, selected } = loaded;
  if (graph.nodes.length === 0) ctx.fail(`${inventoryPath} lists no resources, so there is nothing to document.`, 3);
  const provider = profileOf(graph);
  const t = provider.terms;
  const selectionText = selected ? [selection.account && `${t.account} ${selection.account}`, selection.group && `${t.group} ${selection.group}`, selection.resource && `resource ${String(selection.resource).split('/').pop()}`, selection.tags && `tags ${Object.entries(selection.tags).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(', ')}`].filter(Boolean).join(', ') : null;

  let diff = null;
  if (values.compare) diff = compareSnapshots({ before: { graph: ctx.loadGraph(values.compare), inventory: ctx.loadInventory(values.compare) }, after: { graph: full, inventory } });
  const sha = createHash('sha256').update(readFileSync(resolve(inventoryPath))).digest('hex');

  let doc;
  try {
    doc = buildDocument(graph, inventory, {
      profile, sections, exclude, detail, explicit: values.sections ? sections : [],
      title: values.title ?? template?.title ?? undefined, subtitle: template?.subtitle ?? undefined, overrides: template?.overrides ?? {},
      diff, compareLabel: values.compare ? basename(values.compare) : null,
      inventoryPath: basename(inventoryPath), inventorySha256: sha, generator: ctx.generator,
      workloadTag: values['app-tag'] ?? null, selectionText, rules: loaded.rules ?? null, templateName: template?.name ?? null,
    });
  } catch (err) { if (err.code === 'SA_DOCUMENT_INVALID') ctx.fail(err.message); throw err; }

  // The classification of a template applies unless one was given as an option or in the configuration.
  const active = activeBranding();
  const branding = template?.classification && !active?.classification ? { organization: null, logo: null, accent: null, ...(active ?? {}), classification: template.classification } : active;
  const layout = { pageBreaks: template?.pageBreaks ?? 'sections', breakBefore: template?.breakBefore ?? [], noBreakBefore: template?.noBreakBefore ?? [] };

  const stem = basename(inventoryPath).replace(/\.json$/i, '');
  const suffix = selected ? `-${[selection.account, selection.group, selection.resource && String(selection.resource).split('/').pop(), selection.tags && 'tagged'].filter(Boolean).map(slug).join('-')}` : '';
  const dir = resolve(values.out ?? join('out', 'documents', `${stem}${suffix}`));
  mkdirSync(dir, { recursive: true });
  // Named by what it holds. A selection of sections is never named after a profile, and two different selections
  // never share a name, so one cannot replace the other (or a real profile's document) in the same folder.
  const customIds = doc.custom ? selectSections({ profile, sections, exclude }).ids : null;
  const customName = customIds ? `custom-${customIds.join('-').length <= 40 ? customIds.join('-') : `${customIds[0]}-and-${customIds.length - 1}-more`}-${createHash('sha256').update(JSON.stringify([customIds, doc.detail])).digest('hex').slice(0, 6)}` : null;
  const name = `${slug(stem)}${suffix}-${template?.name ? slug(template.name) || profile : customName ?? profile}-document`;
  const lines = [];
  let ok = true;
  let htmlPath = null;
  if (formats.includes('html') || formats.includes('pdf')) {
    htmlPath = join(dir, `${name}.html`);
    writeFileSync(htmlPath, documentHtml(doc, { generator: ctx.generator, iconDataUri: ctx.brandUri(), branding, ...layout }));
    if (formats.includes('html')) lines.push(`Wrote ${shown(htmlPath)}`);
  }
  if (formats.includes('pdf')) {
    const pdfPath = join(dir, `${name}.pdf`);
    try { printToPdf(htmlPath, pdfPath); lines.push(`Wrote ${shown(pdfPath)}`); } catch (err) {
      lines.push(`PDF not written: ${err.message}`);
      if (!formats.includes('html')) lines.push(`  The HTML it would be printed from is ${shown(htmlPath)}.`);
      if (!pdfOptional) ok = false;
    }
  }
  if (formats.includes('docx')) {
    const file = join(dir, `${name}.docx`);
    writeFileSync(file, documentDocx(doc, { generator: ctx.generator, branding, ...layout }));
    lines.push(`Wrote ${shown(file)} (Word; update the table of contents in Word to add page numbers)`);
  }
  if (formats.includes('md')) {
    const file = join(dir, `${name}.md`);
    writeFileSync(file, documentMarkdown(doc, { generator: ctx.generator, branding }), 'utf8');
    lines.push(`Wrote ${shown(file)} (GitHub-flavoured Markdown)`);
  }
  lines.push(`  ${doc.custom ? doc.audience : `profile ${doc.profile} (${doc.audience})`}, ${doc.detail} detail, ${doc.sections.length} sections: ${doc.sections.map((s) => s.id).join(', ')}`);
  for (const o of doc.omitted) lines.push(`  left out: ${o.id} (${o.reason})`);
  if (template) {
    const keys = blockKeys(doc);
    for (const [id, o] of Object.entries(template.overrides)) {
      const missing = (o.tables ?? []).filter((k) => keys[id] && !keys[id].includes(k));
      if (missing.length) lines.push(`  note: the template names table(s) that the section "${id}" does not have here: ${missing.join(', ')}. It has: ${keys[id].join(', ') || 'none'}.`);
    }
  }
  if (loaded.rules) lines.push(`  your own rules${loaded.rules.name ? ` (${loaded.rules.name})` : ''}: ${loaded.rules.rules} rule(s), ${loaded.rules.findings.length} potential finding(s); not a compliance certification`);
  if (branding?.organization || branding?.logo) lines.push(`  branding: ${[branding.organization, branding.logo && `${branding.logo.type.toUpperCase()} logo`].filter(Boolean).join(', ')}, beside "Generated with SpartanAtlas"`);
  lines.push(`  scope: ${selectionText ?? scopeText(inventory, provider)}; values that look like secrets are not shown. The files stay on this computer.`);
  print(lines);
  if (!ok) process.exit(4);
}
