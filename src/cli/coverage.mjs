// `spartanatlas coverage [inventory.json] [--json]`: what SpartanAtlas does with each
// resource type (the provider profile's coverage catalogue) and, given an inventory, which of
// the types in it have specialised handling and which have generic handling.
// Reads one local file at most and writes to standard output only.

import { refuseSelection } from './commands.mjs';
import { listsNoResources, noResourcesLine } from './empty-inventory.mjs';
import { defaultProfile, profileOf, inventoryProblems } from '../providers/registry.mjs';

const pad = (text, width) => String(text).padEnd(width);
const print = (lines) => process.stdout.write(lines.join('\n') + '\n');

function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? String(c) : pad(c, widths[i]))).join('  ').trimEnd();
  return [line(headers), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)];
}

export function coverage(ctx, [inventoryPath], values) {
  refuseSelection(ctx, values, 'coverage', 'It reports on the whole inventory.');
  // The catalogue is the provider's own: that of the inventory when one is given, else the default provider's.
  let inventory = null;
  if (inventoryPath) {
    try { inventory = ctx.loadInventory(inventoryPath); } catch (err) { ctx.fail(`Cannot read ${inventoryPath}: ${err.message}`); }
    if (!inventory || typeof inventory !== 'object' || !Array.isArray(inventory.resources)) ctx.fail(`${inventoryPath} is not an inventory: it has no "resources" list.`);
    // The same check every other command makes: a file they refuse is not reported on as if it held nothing.
    const problems = inventoryProblems(inventory);
    if (problems.length) ctx.fail(`${inventoryPath} is not an inventory this version reads:\n  - ${problems.slice(0, 20).join('\n  - ')}`);
  }
  const profile = inventory ? profileOf(inventory) : defaultProfile();
  const catalogue = profile.coverage;
  const rows = catalogue.matrix();
  if (!rows.length) ctx.fail(`There is no coverage catalogue for the provider of ${inventoryPath}.`);
  const summary = catalogue.summary(rows);
  const found = inventory ? catalogue.inventoryCoverage(inventory, rows) : null;

  if (inventory && listsNoResources(inventory) && values.json) process.stderr.write(`spartanatlas: ${noResourcesLine(inventory)}\n`);
  if (values.json) {
    const types = rows.map(({ type, label, category, area, icon, facts, relationships, docs, tests, limits, handling }) => ({ type, label, category, area, handling, icon, facts, relationships, docs, tests, limits }));
    const out = { provider: profile.name, summary, limits: catalogue.limits(), types };
    if (found) out.inventory = { file: inventoryPath, ...found };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  const lines = [];
  if (found) {
    const t = found.totals;
    lines.push(`Coverage of ${inventoryPath}`, '');
    if (listsNoResources(inventory)) lines.push(noResourcesLine(inventory), '');
    // "N resources" or "N resources and M child records": the pair every command states.
    const counted = (x) => `${x.resources} resources${x.childRecords ? ` and ${x.childRecords} child records` : ''}`;
    lines.push(`${counted(t)} of ${t.types} type${t.types === 1 ? "" : "s"}.`);
    lines.push(`  Specialised handling: ${t.specialised.types} types, ${counted(t.specialised)} (curated facts or links, with a test).`);
    lines.push(`  Recognised:           ${t.recognised.types} types, ${counted(t.recognised)} (named and given an icon; nothing more is claimed).`);
    lines.push(`  Generic handling:     ${t.generic.types} types, ${counted(t.generic)} (not in the catalogue).`);
    lines.push('', 'Every resource is listed, drawn and reported whatever its handling; generic handling means a generic icon and no curated facts.', '');
    lines.push(...table(['Type', 'Shown as', 'Count', 'Handling', 'Facts', 'Relationships'], found.types.map((x) => [x.type, x.label, x.count, x.handling, x.facts, x.relationships.join(', ') || 'none'])));
    const limited = found.types.filter((x) => x.limits);
    if (limited.length) {
      lines.push('', 'Limits that apply to the types in this inventory:');
      for (const x of limited) lines.push(`  ${x.type}: ${x.limits}`);
    }
  } else {
    lines.push(catalogue.title, '');
    lines.push(`${summary.types} resource types recognised; ${summary.withFacts} with curated key facts, ${summary.withRelationships} with relationship mappings, ${summary.withTests} with a test.`);
    lines.push(`${summary.specialised} specialised (facts or relationships, and tested), ${summary.recognised} recognised only.`);
    lines.push(`${summary.explicitRules} relationship rules read a resource ID; ${summary.configurationRules} read another setting.`, '');
    lines.push(...table(['Area', 'Types', 'Facts', 'Relationships', 'Tested', 'Specialised'], summary.byArea.map((a) => [a.area, a.types, a.withFacts, a.withRelationships, a.withTests, a.specialised])), '');
    lines.push(...table(['Type', 'Shown as', 'Area', 'Handling', 'Icon', 'Facts', 'Tested', 'Relationships'], rows.map((r) => [r.type, r.label, r.area, r.handling, r.icon, r.facts, r.tests ? 'yes' : 'no', r.relationships.join(', ') || 'none'])));
    lines.push('', 'A type that is not listed is still read, listed, drawn with a generic icon and shown in every report.');
    lines.push(`Give an inventory file to see how the types in it are handled. Mappings, documentation links and limits: ${catalogue.doc}.`);
  }
  print(lines);
}
