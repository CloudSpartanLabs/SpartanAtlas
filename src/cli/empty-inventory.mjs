// An inventory that is valid but lists no resources: one rule for every command.
//
//   Commands that write output (render, explore, report, document, export, run, serve) and
//   trace refuse it with exit code 3 and write nothing: an empty report is rarely wanted
//   and is easily read as "there is nothing there".
//   Commands that answer a question (findings, search, access, coverage) and snapshot save
//   end with exit code 0 and say so in one line.
//
// Either way, when the resource list was not read or was read in part, the line adds
// that this is not the same as no resources existing.

const lower = (s) => String(s ?? '').toLowerCase();

export const NO_RESOURCES = 'This inventory lists no resources.';
export const NOT_NONE = 'The resource list was not read in full, so that is not the same as none existing.';

/** True for a graph, or an inventory, without a single resource. */
export const listsNoResources = (source) => (Array.isArray(source?.nodes) ? source.nodes.length === 0 : Array.isArray(source?.resources) && source.resources.length === 0);

/** True when the inventory records that its resource list was not read, or only in part. Accepts an inventory or a graph. */
export function resourceListIncomplete(source) {
  const sections = source?.sections ?? source?.discovery?.sections ?? {};
  const status = lower(sections?.resources?.status);
  return Boolean(status) && status !== 'ok' && status !== 'empty';
}

/** The one line a query command prints for an inventory without resources. */
export const noResourcesLine = (source) => `${NO_RESOURCES}${resourceListIncomplete(source) ? ` ${NOT_NONE}` : ''}`;

/** The message an output command refuses with (exit code 3). `verb`: report, document, export, explore, trace. */
export const refusalText = (inventoryPath, source, verb) => `${inventoryPath} lists no resources, so there is nothing to ${verb}.${resourceListIncomplete(source) ? ` ${NOT_NONE}` : ''}`;

/** What a query command says when the inventory has resources but the selection holds none of them. */
export const NOTHING_SELECTED = 'No resource matches that selection.';
