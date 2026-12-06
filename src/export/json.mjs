// Structured JSON export: the normalized graph and the export tables in one
// versioned file, for scripts and other tools. Schema: schemas/spartanatlas-export.schema.json.
//
// Secrets are handled as in every other export: the tables come from
// src/export/tables.mjs (already redacted), and the graph passes through redact()
// here, so a value whose name or content looks like a secret is replaced with
// SECRET_MARK. Output is deterministic: the same graph gives the same text.

import { buildTables, tableSlug } from './tables.mjs';
import { redact, SECRET_MARK } from '../report/facts.mjs';
import { writeJsonFile } from '../util/json-write.mjs';

export const EXPORT_SCHEMA = 'spartanatlas.export/v1';

/**
 * The export as a plain object.
 * @param graph      a SpartanAtlas graph, already narrowed to what should be exported
 * @param inventory  the inventory it was built from
 * @param opts       { title, generator, selection? } (selection: what the user narrowed the export to, as text)
 */
export function exportObject(graph, inventory, { title, generator, selection } = {}) {
  const tables = buildTables(graph, inventory, { generator, title });
  const safe = redact(graph);
  return {
    schema: EXPORT_SCHEMA,
    title: String(redact(String(title ?? 'SpartanAtlas export')).value),
    generator: String(generator ?? 'SpartanAtlas'),
    source: {
      inventoryFormat: inventory?.format ?? null,
      retrievedAt: inventory?.retrievedAt ?? null,
      graphFormat: graph?.format ?? null,
    },
    selection: selection ? String(selection) : null,
    redaction: {
      marker: SECRET_MARK,
      replacedInGraph: safe.secrets.length,
      note: 'Values whose property name or content looks like a secret are replaced with the marker. The match is by name and shape, so read the file before you share it.',
    },
    graph: safe.value,
    tables: tables.map((t) => ({
      name: t.name,
      slug: tableSlug(t.name),
      columns: (t.columns ?? []).map((c) => ({ key: c.key, label: c.label ?? c.key, ...(c.type ? { type: c.type } : {}) })),
      rows: (t.rows ?? []).map((r) => Object.fromEntries((t.columns ?? []).map((c) => [c.key, r?.[c.key] ?? null]))),
    })),
  };
}

/** The export as JSON text (two-space indent, trailing newline). */
export function toExportJson(graph, inventory, opts = {}) {
  return `${JSON.stringify(exportObject(graph, inventory, opts), null, 2)}\n`;
}

/** Write the export to a file: the same bytes as toExportJson, without building them as one string, so a very large inventory fits. */
export function writeExportJson(file, graph, inventory, opts = {}) {
  writeJsonFile(file, exportObject(graph, inventory, opts));
}
