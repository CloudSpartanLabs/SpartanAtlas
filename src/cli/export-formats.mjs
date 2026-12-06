// The export formats beyond Excel, CSV and draw.io: Visio (.vsdx), Word (.docx),
// SVG and PNG pictures of the diagrams, and structured JSON. Called by exportCmd
// in src/cli/commands.mjs with a graph that is already narrowed to the selection,
// so --subscription, --resource-group, --resource and --tag apply to every format.

import { shownPath } from '../util/shown-path.mjs';
import { profileOf } from '../providers/registry.mjs';
import { writeFileSync, mkdirSync, rmdirSync } from 'node:fs';
import { resolve, relative, basename, join, sep } from 'node:path';
import { buildScene, MAX_SHAPES_PER_PAGE } from '../export/diagram-scene.mjs';
import { sceneToVsdx } from '../export/vsdx.mjs';
import { toDocx } from '../export/docx.mjs';
import { toSvgPages, svgToPng, localIcons } from '../export/image.mjs';
import { writeExportJson } from '../export/json.mjs';

/** Every format `export --format` accepts, in the order they are written. */
export const EXPORT_FORMATS = ['xlsx', 'csv', 'drawio', 'vsdx', 'docx', 'svg', 'png', 'json'];
/** The formats this module writes. */
/** What `export` writes with no --format: everything that needs no browser. `--format all` adds PNG. */
export const DEFAULT_EXPORT_FORMATS = EXPORT_FORMATS.filter((f) => f !== 'png');
export const EXTRA_FORMATS = ['vsdx', 'docx', 'svg', 'png', 'json'];

const shown = (p) => shownPath(p);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Write the requested extra formats into `dir`.
 * @param o.formats      the formats asked for
 * @param o.pngOptional  true when png was not asked for by name (--format all): a missing browser is then a note, not a failure
 * @param o.lines        output lines, appended to
 * @returns {boolean} false when a format that was asked for by name could not be written
 */
export function writeExtraFormats(ctx, { formats, pngOptional = false, graph, inventory, name, dir, title, selectionText, values = {}, lines }) {
  let ok = true;
  const generator = ctx.generator;
  const split = (pages) => (pages.some((p) => /\(\d+ of \d+\)$/.test(p.name)) ? `; large parts are split so no page holds more than ${MAX_SHAPES_PER_PAGE} resources` : '');

  if (formats.includes('vsdx')) {
    const scene = buildScene(graph, { title, generator });
    const file = join(dir, `${name}.vsdx`);
    writeFileSync(file, sceneToVsdx(scene, { title, generator }));
    lines.push(`Wrote ${shown(file)} (Visio drawing, ${plural(scene.pages.length, 'page')}${split(scene.pages)}; every shape and connector is editable)`);
  }
  if (formats.includes('docx')) {
    const file = join(dir, `${name}.docx`);
    writeFileSync(file, toDocx(graph, inventory, { title, generator }));
    lines.push(`Wrote ${shown(file)} (Word document; update the table of contents in Word to add page numbers)`);
  }
  if (formats.includes('json')) {
    const file = join(dir, `${name}.json`);
    writeExportJson(file, graph, inventory, { title, generator, selection: selectionText });
    lines.push(`Wrote ${shown(file)} (graph and tables, schema spartanatlas.export/v1)`);
  }
  if (formats.includes('svg') || formats.includes('png')) {
    // The option that names a local copy of the provider's icons has the provider's own name.
    const profile = profileOf(graph);
    const iconsAt = profile.icons.option ? values[profile.icons.option] : null;
    const iconOf = values['plain-shapes'] ? null : localIcons(iconsAt ? resolve(iconsAt) : undefined, profile);
    const pages = toSvgPages(graph, { title, generator, iconOf });
    if (formats.includes('svg')) {
      const out = join(dir, 'svg');
      mkdirSync(out, { recursive: true });
      for (const p of pages) writeFileSync(join(out, `${p.file}.svg`), p.svg, 'utf8');
      lines.push(`Wrote ${plural(pages.length, 'SVG picture')} in ${shown(out)}/ (one per diagram page${split(pages)})`);
    }
    if (formats.includes('png')) {
      const out = join(dir, 'png');
      mkdirSync(out, { recursive: true });
      let written = 0;
      let reduced = 0;
      try {
        for (const p of pages) {
          const r = svgToPng(p.svg, join(out, `${p.file}.png`), { width: p.width, height: p.height });
          written++;
          if (r.scale < 2) reduced++;
        }
        lines.push(`Wrote ${plural(written, 'PNG picture')} in ${shown(out)}/ (rendered at 2x by the local browser${reduced ? `; ${reduced} very large ${reduced === 1 ? 'page was' : 'pages were'} rendered at a smaller scale` : ''})`);
      } catch (err) {
        lines.push(`PNG not written${written ? ` after ${written} of ${pages.length}` : ''}: ${err.message}`);
        if (!written) { try { rmdirSync(out); } catch { /* not empty, or already gone: leave it */ } }
        if (!pngOptional) ok = false;
      }
    }
  }
  return ok;
}
