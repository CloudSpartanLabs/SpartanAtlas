// What SpartanAtlas says when an output is very large. Nothing is cut here: a file is
// written whole or not at all, and these lines say in plain words what to expect of it
// and how to get something smaller. The numbers come from opening such files in a
// browser on an ordinary workstation (docs/performance.md).

import { statSync } from 'node:fs';

const MB = 1024 * 1024;
export const SIZE_NOTES = {
  // An HTML report: one page that a browser has to lay out in full.
  html: { slow: 50 * MB, unusable: 200 * MB },
  // A draw.io file: diagrams.net reads the whole file into the page.
  drawio: { slow: 30 * MB, unusable: 150 * MB },
};
/** How many resources a details report can hold before a browser is slow to open it. */
export const DETAILS_RESOURCES_SLOW = 5000;

const NARROW = 'Narrow it with --account, --group, --resource or --tag';
const size = (bytes) => `${Math.round(bytes / MB)} MB`;

/** A note for a file that was written and is large, or null. `kind`: 'html' | 'drawio'. */
export function largeFileNote(path, kind) {
  const limits = SIZE_NOTES[kind];
  let bytes;
  try { bytes = statSync(path).size; } catch { return null; }
  if (!limits || bytes < limits.slow) return null;
  if (kind === 'html') {
    return bytes >= limits.unusable
      ? `  This page is ${size(bytes)}. A browser may not be able to open a page this large, and it cannot be printed to PDF. ${NARROW}, or use the Excel or CSV export and the explorer for the whole inventory.`
      : `  This page is ${size(bytes)}. A browser needs a while to open it and printing it to PDF may not finish. ${NARROW}, or use the Excel or CSV export and the explorer for the whole inventory.`;
  }
  return bytes >= limits.unusable
    ? `  This file is ${size(bytes)}. draw.io may not be able to open a file this large. ${NARROW} to get one file per part, or use the SVG pictures, which are one file per page.`
    : `  This file is ${size(bytes)}. draw.io needs a while to open it. ${NARROW} to get one file per part.`;
}

/**
 * The plain message for an output that could not be built because it is too large to
 * hold as one text (the engine's "Invalid string length"), or null for any other error.
 */
export function tooLargeMessage(err, command) {
  if (!(err instanceof RangeError) || !/Invalid string length/i.test(String(err.message))) return null;
  return `The ${command ? `output of "${command}"` : 'output'} is too large to write as one file: it would be more than about 500 MB of text. Nothing was cut and no partial file should be used.\n`
    + `${NARROW} and run it once per part. For the whole inventory at once, the Excel, CSV and JSON exports and the explorer do not have this limit.`;
}
