// The atlas view: one self-contained page that draws a scene (atlas-scene.mjs) as
// an interactive SVG canvas. Offline like every other page: the scene is embedded as
// JSON, the script and styles are inline, nothing is fetched, and the page carries a
// Content-Security-Policy that allows no network at all.
//
// It is our own renderer, used for the diagrams that are too large or too varied
// for the architecture diagrams: boxes can be opened and closed, the page never
// draws more than a set number of resources at once, and the layout can be moved by
// hand and saved.

import { atlasKernel, KERNEL } from './atlas-kernel.mjs';
import { atlasClient } from './atlas-client.mjs';
import { POTENTIAL_WORDING } from './diagram-findings.mjs';
import { CATEGORY_ORDER } from './atlas-scene.mjs';
import { scriptHash } from './csp.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// JSON inside a <script> element: "<" must not be able to close the element.
export const embedJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// The one script of the page: the layout kernel and the client, the same text on every atlas page.
const kernelSource = atlasKernel.toString();
const clientSource = atlasClient.toString();
for (const src of [kernelSource, clientSource]) if (/<\/script|<!--/i.test(src)) throw new Error('atlas script source must not contain a script end tag or an HTML comment');
export const ATLAS_SCRIPT = `
(function () {
  'use strict';
  var K = (${kernelSource})();
  (${clientSource})(K, JSON.parse(document.getElementById('atlas-data').textContent));
}());
`;
// The policy allows that script by its SHA-256 and nothing else; nothing may be loaded from anywhere.
export const ATLAS_CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src ${scriptHash(ATLAS_SCRIPT)}; img-src data:`;
const HEX = /^#[0-9a-f]{6}$/;
const SAFE_HREF = /^[A-Za-z0-9._~%/-]+$/;

// Light then dark. Category colours are used for a stripe and a small glyph, never as
// the only sign of anything: every card also names its type.
const CATEGORY_COLOURS = {
  compute: ['#2563eb', '#60a5fa'], network: ['#0e7490', '#22d3ee'], storage: ['#7c3aed', '#a78bfa'], security: ['#dc2626', '#f87171'], identity: ['#c026d3', '#e879f9'],
  data: ['#ea580c', '#fb923c'], integration: ['#15803d', '#4ade80'], management: ['#475569', '#94a3b8'], other: ['#64748b', '#cbd5e1'],
};

const CSS = `
  :root { color-scheme: light dark; --fg: #0f172a; --muted: #526077; --bg: #eef1f5; --panel: #ffffff; --line: #d5dce8; --head: #f1f4f9; --link: #0e7490; --brand: #111c2e; --brand-2: #1b2a44; --accent: #5ed6b4; --sel: #e0f2fe; --canvas: #f6f8fb; --box: #ffffff; --box-2: #f3f6fa; --wire: #64748b; --high: #b91c1c; --medium: #b45309; --low: #1d4ed8; --info: #475569; --cross: #9333ea; --add: #15803d; --mod: #b45309; --rem: #b91c1c;
${CATEGORY_ORDER.map((c) => `--c-${c}: ${CATEGORY_COLOURS[c][0]};`).join(' ')} }
  @media (prefers-color-scheme: dark) { :root { --fg: #e2e8f0; --muted: #9aa8bd; --bg: #0b1220; --panel: #111a2e; --line: #2a3a5c; --head: #172442; --link: #67e8f9; --sel: #12314a; --canvas: #0d1526; --box: #121c33; --box-2: #16223d; --wire: #8ea0bd; --high: #f87171; --medium: #fbbf24; --low: #93c5fd; --info: #94a3b8; --cross: #c084fc; --add: #4ade80; --mod: #fbbf24; --rem: #f87171;
${CATEGORY_ORDER.map((c) => `--c-${c}: ${CATEGORY_COLOURS[c][1]};`).join(' ')} } }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  a { color: var(--link); text-underline-offset: 0.2em; }
  :focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 3px; }
  #app { display: flex; flex-direction: column; height: 100vh; min-height: 30rem; background: var(--bg); }
  header.top { background: linear-gradient(135deg, var(--brand), var(--brand-2)); color: #f1f5f9; padding: 0.6rem 1rem 0.65rem; border-bottom: 3px solid var(--accent); display: flex; gap: 0.85rem; align-items: center; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 0.55rem; text-decoration: none; color: #fff; }
  .brand img[hidden] { display: none; }
  .brand img { width: 2.1rem; height: 2.1rem; border-radius: 0.45rem; }
  .brand-name { font-weight: 700; letter-spacing: 0.02em; font-size: 0.95rem; display: block; }
  .brand-tag { font-size: 0.68rem; color: #9fb3cc; display: block; }
  .titles { flex: 1 1 18rem; min-width: 0; }
  .titles h1 { margin: 0; font-size: 1.15rem; line-height: 1.25; color: #fff; overflow-wrap: anywhere; }
  .titles p { margin: 0.1rem 0 0; color: #c6d3e3; font-size: 0.8rem; max-width: 70rem; }
  header.top a { color: #a5f3fc; }
  .nav { position: relative; font-size: 0.85rem; }
  .nav summary { cursor: pointer; padding: 0.3rem 0.7rem; border: 1px solid #3b4d6e; border-radius: 0.45rem; color: #e2e8f0; list-style: none; }
  .nav summary::-webkit-details-marker { display: none; }
  .nav ul { position: absolute; right: 0; top: 2.2rem; z-index: 20; margin: 0; padding: 0.4rem; list-style: none; background: var(--panel); border: 1px solid var(--line); border-radius: 0.6rem; min-width: 17rem; max-height: 70vh; overflow: auto; box-shadow: 0 8px 24px rgb(15 23 42 / 25%); }
  .nav li a { display: block; padding: 0.3rem 0.55rem; border-radius: 0.35rem; color: var(--link); text-decoration: none; overflow-wrap: anywhere; }
  .nav li a:hover, .nav li a[aria-current] { background: var(--head); }
  .nav li.sep { margin-top: 0.3rem; padding: 0.3rem 0.55rem 0.1rem; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
  .bar { display: flex; flex-wrap: wrap; gap: 0.4rem 0.9rem; align-items: center; padding: 0.45rem 1rem; background: var(--panel); border-bottom: 1px solid var(--line); }
  .bar .grp { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem; }
  .bar .lbl { font-size: 0.68rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin-right: 0.15rem; }
  button { font: inherit; color: var(--fg); background: var(--head); border: 1px solid var(--line); border-radius: 0.45rem; padding: 0.28rem 0.65rem; cursor: pointer; }
  button:hover { border-color: var(--link); }
  button[aria-pressed="true"] { background: var(--sel); border-color: var(--link); font-weight: 600; box-shadow: inset 0 -2px 0 var(--link); }
  .work { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(17rem, 23rem); }
  .stage { position: relative; min-width: 0; min-height: 0; background: var(--canvas); background-image: radial-gradient(var(--line) 1px, transparent 1px); background-size: 22px 22px; overflow: hidden; }
  svg.canvas, #cv { width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; }
  #cv.moving { cursor: grabbing; }
  #status { position: absolute; left: 0.6rem; bottom: 0.5rem; right: 9rem; margin: 0; font-size: 0.76rem; color: var(--muted); background: color-mix(in srgb, var(--panel) 88%, transparent); border: 1px solid var(--line); border-radius: 0.45rem; padding: 0.2rem 0.55rem; width: fit-content; max-width: calc(100% - 10rem); }
  .zoom { position: absolute; right: 0.6rem; bottom: 0.5rem; display: flex; gap: 0.25rem; }
  .zoom button { min-width: 2rem; padding: 0.25rem 0.5rem; background: var(--panel); }
  .side { border-left: 1px solid var(--line); background: var(--panel); min-height: 0; display: flex; flex-direction: column; }
  .tabs { display: flex; border-bottom: 1px solid var(--line); }
  .tabs button { flex: 1; border: 0; border-radius: 0; background: none; padding: 0.5rem 0.4rem; border-bottom: 3px solid transparent; color: var(--muted); font-weight: 600; }
  .tabs button[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
  .pane { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0.8rem 0.9rem 1.2rem; }
  .pane h2 { margin: 0 0 0.2rem; font-size: 1.05rem; overflow-wrap: anywhere; }
  .pane h3 { margin: 1rem 0 0.35rem; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .pane p { margin: 0.3rem 0; }
  label { display: block; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); margin-top: 0.5rem; }
  label.check, label.inline { display: flex; gap: 0.4rem; align-items: center; text-transform: none; letter-spacing: 0; font-weight: 500; font-size: 0.85rem; color: var(--fg); margin-top: 0.3rem; }
  label.inline select { width: auto; margin: 0; }
  input[type="search"], select { width: 100%; margin-top: 0.15rem; padding: 0.38rem 0.5rem; font: inherit; color: var(--fg); background: var(--panel); border: 1px solid var(--line); border-radius: 0.45rem; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 0 0.6rem; }
  details.more > summary { cursor: pointer; margin-top: 0.6rem; font-size: 0.8rem; color: var(--link); }
  .muted { color: var(--muted); } .small { font-size: 0.78rem; }
  .facts { margin: 0.5rem 0; display: grid; grid-template-columns: 7.2rem minmax(0, 1fr); gap: 0.2rem 0.7rem; font-size: 0.85rem; }
  .facts dt { color: var(--muted); } .facts dd { margin: 0; overflow-wrap: anywhere; }
  .tag { display: inline-block; font-size: 0.74rem; padding: 0 0.45rem; margin: 0 0.25rem 0.25rem 0; border: 1px solid var(--line); border-radius: 999px; background: var(--head); overflow-wrap: anywhere; }
  .acts a { margin-right: 1rem; }
  ul.plain { list-style: none; margin: 0; padding: 0; }
  ul.plain li { padding: 0.35rem 0; border-top: 1px solid var(--line); font-size: 0.85rem; overflow-wrap: anywhere; }
  ul.plain li:first-child { border-top: 0; }
  .sev { display: inline-block; font-size: 0.66rem; font-weight: 700; padding: 0 0.4rem; border-radius: 999px; border: 1px solid currentColor; text-transform: uppercase; letter-spacing: 0.04em; }
  .sev.high { color: var(--high); } .sev.medium { color: var(--medium); } .sev.low { color: var(--low); } .sev.info { color: var(--info); }
  .seg { display: flex; flex-wrap: wrap; gap: 0.3rem; }
  .linklike { all: unset; cursor: pointer; font-weight: 600; color: var(--link); overflow-wrap: anywhere; }
  .linklike:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
  .vlist { position: relative; overflow: auto; height: 20rem; border: 1px solid var(--line); border-radius: 0.5rem; margin-top: 0.4rem; }
  .vinner { position: relative; }
  .vrow { left: 0; right: 0; padding: 0.25rem 0.55rem; border-bottom: 1px solid var(--line); overflow: hidden; font-size: 0.84rem; }
  .vrow .small { overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; }
  .dot { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 2px; margin-right: 0.4rem; background: var(--c-other); }
  .hopn { font-size: 0.7rem; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 0.4rem; margin-left: 0.35rem; }
  .hopn.inferred { border-style: dashed; }
  .legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.35rem; font-size: 0.84rem; }
  .legend li { display: grid; grid-template-columns: 3.2rem minmax(0, 1fr); gap: 0.5rem; align-items: center; }
  .legend svg { width: 3.2rem; height: 1.3rem; display: block; }
  .note { font-size: 0.8rem; color: var(--muted); margin: 0.4rem 0; }
  kbd { font: 0.75rem ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 0.3rem; padding: 0 0.3rem; background: var(--head); }
${CATEGORY_ORDER.map((c) => `  .dot.c-${c} { background: var(--c-${c}); } .c-${c} .cstripe, .c-${c} .glyph, .chip.c-${c} rect { fill: var(--c-${c}); }`).join('\n')}

  /* The canvas */
  svg text { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; fill: var(--fg); }
  .bbg { fill: var(--box-2); stroke: var(--line); stroke-width: 1.2; }
  .box.open > .bhead .bheadbg { fill: var(--head); stroke: var(--line); stroke-width: 1.2; }
  .box.open .bhead { cursor: pointer; }
  .box.closed { cursor: pointer; }
  .box.closed .bbg { fill: var(--box); stroke-width: 1.4; }
  .box.k-container > .bbg { fill: color-mix(in srgb, var(--box-2) 55%, var(--canvas)); stroke-dasharray: 7 4; }
  .box.k-account > .bbg { stroke: var(--link); stroke-width: 1.5; }
  .box.k-network > .bbg { stroke: var(--c-network); stroke-width: 1.8; }
  .box.k-subnet > .bbg { stroke: var(--c-network); stroke-dasharray: 5 3; fill: var(--box); }
  .box.k-outside > .bbg, .box.k-context > .bbg, .box.k-unlinked > .bbg { stroke-dasharray: 3 3; }
  .box.k-removed > .bbg { stroke: var(--rem); stroke-dasharray: 6 4; }
  .box.k-lane > .bbg { fill: none; stroke-dasharray: 2 5; }
  .bstripe { fill: var(--accent); }
  .box.k-account .bstripe { fill: var(--link); } .box.k-outside .bstripe, .box.k-context .bstripe, .box.k-unlinked .bstripe { fill: var(--muted); } .box.k-removed .bstripe { fill: var(--rem); }
  .blabel { font-size: 13px; font-weight: 650; }
  .bsub, .bcount, .brow, .bov { font-size: 11px; fill: var(--muted); }
  .bov { fill: var(--fg); font-weight: 600; }
  .chip text { font-size: 10.5px; fill: var(--muted); }
  .card { cursor: pointer; }
  .cbg { fill: var(--box); stroke: var(--line); stroke-width: 1.2; }
  .card.unres .cbg { stroke-dasharray: 4 3; fill: var(--box-2); }
  .card.ctx .cbg { fill: var(--box-2); }
  .card.pseudo .cbg { rx: 22px; }
  .glyph { opacity: 0.92; }
  .cname { font-size: 12px; font-weight: 600; }
  .csub { font-size: 10.5px; fill: var(--muted); }
  .csub.cost { fill: var(--fg); font-weight: 600; }
  .costbar { fill: var(--accent); }
  .more rect { fill: none; stroke: var(--muted); stroke-dasharray: 5 4; stroke-width: 1.2; }
  .more { cursor: pointer; }
  .fold rect { fill: var(--head); stroke: var(--line); } .fold text { font-size: 9.5px; fill: var(--muted); font-weight: 700; }
  .newmark rect { fill: var(--accent); } .newmark text { font-size: 8.5px; font-weight: 700; fill: #0b2b24; }
  .pill text { font-size: 10px; font-weight: 700; }
  .pill.reported rect { stroke: none; } .pill.reported text { fill: #fff; }
  .pill.reported.s-high rect { fill: var(--high); } .pill.reported.s-medium rect { fill: var(--medium); } .pill.reported.s-low rect { fill: var(--low); } .pill.reported.s-info rect { fill: var(--info); }
  @media (prefers-color-scheme: dark) { .pill.reported text { fill: #0b1220; } }
  .pill.potential rect { fill: var(--box); stroke-width: 1.4; stroke-dasharray: 3 2; }
  .pill.potential.s-high rect { stroke: var(--high); } .pill.potential.s-medium rect { stroke: var(--medium); } .pill.potential.s-low rect { stroke: var(--low); } .pill.potential.s-info rect { stroke: var(--info); }
  .pill.potential.s-high text { fill: var(--high); } .pill.potential.s-medium text { fill: var(--medium); } .pill.potential.s-low text { fill: var(--low); } .pill.potential.s-info text { fill: var(--info); }
  .chg circle { fill: var(--box); stroke-width: 2; } .chg text { font-size: 13px; font-weight: 800; }
  .ch-a .chg circle { stroke: var(--add); } .ch-a .chg text { fill: var(--add); } .ch-a .cbg { stroke: var(--add); stroke-width: 2.4; }
  .ch-m .chg circle { stroke: var(--mod); } .ch-m .chg text { fill: var(--mod); } .ch-m .cbg { stroke: var(--mod); stroke-width: 2.4; stroke-dasharray: 9 3; }
  .ch-r .chg circle { stroke: var(--rem); } .ch-r .chg text { fill: var(--rem); } .ch-r .cbg { stroke: var(--rem); stroke-width: 1.8; stroke-dasharray: 2 3; } .ch-r .cname { text-decoration: line-through; }
  .link .wire { fill: none; stroke: var(--wire); stroke-width: 1.3; opacity: 0.7; }
  .link .hit { fill: none; stroke: transparent; stroke-width: 12; cursor: pointer; }
  .link.inferred .wire { stroke-dasharray: 6 4; }
  .link.unres .wire { stroke-dasharray: 2 4; }
  .link.priv .wire { stroke-width: 2.6; }
  .link.hv .wire { stroke: var(--link); stroke-width: 2.2; opacity: 1; }
  .lcount { fill: var(--panel); stroke: var(--wire); stroke-width: 1.2; } .lcounttext { font-size: 9.5px; font-weight: 700; }
  .llabel { font-size: 10.5px; font-weight: 600; display: none; paint-order: stroke; stroke: var(--canvas); stroke-width: 4px; }
  .link.hl .llabel, .link.hv .llabel { display: block; }
  .diamond { fill: var(--canvas); stroke: var(--cross); stroke-width: 1.6; } .diamond.full { fill: var(--cross); }
  #arrow path { fill: var(--wire); }
  .ov-cross .link:not(.cross) .wire { opacity: 0.12; }
  .ov-cross .link.cross .wire { stroke: var(--cross); stroke-width: 2; opacity: 0.95; }
  .ov-cross .link.cross.x2 .wire { stroke-width: 3; }
  .has-hl .card:not(.hl):not(.sel), .has-hl .box.closed:not(.hl):not(.sel), .has-hl .more { opacity: 0.32; }
  .has-hl .link:not(.hl) .wire { opacity: 0.08; }
  .has-hl .link:not(.hl) .lcount, .has-hl .link:not(.hl) .lcounttext, .has-hl .link:not(.hl) .diamond { opacity: 0.15; }
  .link.hl .wire { stroke: var(--link); stroke-width: 2.4; opacity: 1; }
  .card.hl .cbg, .box.closed.hl .bbg { stroke: var(--link); stroke-width: 2; }
  .card.sel .cbg, .box.sel > .bbg { stroke: var(--link); stroke-width: 3; fill: var(--sel); }
  .dragging { opacity: 0.8; }
  .man > .cbg, .box.man > .bbg { filter: drop-shadow(0 1px 0 var(--accent)); }
  .hop rect { fill: var(--link); } .hop text { font-size: 10px; font-weight: 700; fill: var(--panel); }
  g[data-ref]:focus-visible { outline: none; }
  g[data-ref]:focus-visible > .cbg, g[data-ref]:focus-visible > .bbg, g.more:focus-visible > rect { stroke: var(--link); stroke-width: 3; }
  noscript p { margin: 1rem; padding: 1rem; background: var(--panel); border: 1px solid var(--line); border-radius: 0.5rem; }

  @media (max-width: 60rem) { #app { height: auto; } .work { grid-template-columns: minmax(0, 1fr); } .stage { height: 70vh; } .side { border-left: 0; border-top: 1px solid var(--line); max-height: 80vh; } }
  @media print {
    :root { color-scheme: light; --fg: #0f172a; --muted: #4b5568; --bg: #fff; --panel: #fff; --line: #b8c2d1; --head: #eef2f7; --link: #0b5f73; --canvas: #fff; --box: #fff; --box-2: #f6f8fb; --wire: #475569; --sel: #fff; --high: #b91c1c; --medium: #b45309; --low: #1d4ed8; --info: #475569; --cross: #7e22ce; --add: #15803d; --mod: #b45309; --rem: #b91c1c;
${CATEGORY_ORDER.map((c) => `--c-${c}: ${CATEGORY_COLOURS[c][0]};`).join(' ')} }
    body { background: #fff; }
    #app { height: auto; display: block; }
    .bar, .zoom, .tabs, .nav, #p-find, #p-sel, #status { display: none !important; }
    header.top { background: none; color: #0f172a; border-bottom: 2px solid #0f172a; padding: 0 0 3mm; }
    .titles h1 { color: #0f172a; } .titles p, .brand-tag { color: #4b5568; } .brand { color: #0f172a; }
    .work { display: block; }
    .stage { background: none; height: 165mm; overflow: visible; break-inside: avoid; }
    .side { border: 0; display: block; }
    #p-legend { display: block !important; overflow: visible; padding: 4mm 0 0; }
    .has-hl .card, .has-hl .box, .has-hl .link .wire { opacity: 1 !important; }
    @page { size: A4 landscape; margin: 10mm; }
  }
`;

const legendSwatch = (inner) => `<svg viewBox="0 0 64 26" aria-hidden="true">${inner}</svg>`;

/**
 * @param o.scene      a scene from atlas-scene.mjs
 * @param o.file       this page's file name (used for the saved layout's name and the menu)
 * @param o.backLink   optional { href, label }
 * @param o.nav        optional [{ href, label, group? }] links to the other diagrams, same folder
 * @param o.generator  generator meta value
 * @param o.iconDataUri optional page icon and brand mark (PNG data URI)
 * @param o.colours    optional { accent, <category> } validated six-digit hex values
 * @param o.heading    optional text that replaces the scene's title
 */
export function atlasPage({ scene, file = '', backLink, nav = [], generator, iconDataUri, colours = {}, heading }) {
  const D = { ...scene, file: String(file).replace(/\.html$/i, '') };
  const title = heading ?? D.title;
  if (heading) D.title = heading;
  const colourCss = Object.entries(colours).filter(([k, v]) => (k === 'accent' || CATEGORY_ORDER.includes(k)) && HEX.test(String(v)))
    .map(([k, v]) => `--${k === 'accent' ? 'accent' : `c-${k}`}: ${v};`).join(' ');
  const safe = (h) => (typeof h === 'string' && SAFE_HREF.test(h) && !h.startsWith('/') && !h.includes('//') ? h : null);
  const navItems = nav.filter((n) => safe(n.href));
  let lastGroup = null;
  const navHtml = navItems.length ? `<details class="nav"><summary>Diagrams ▾</summary><ul>
${navItems.map((n) => { const sep = n.group && n.group !== lastGroup ? `<li class="sep">${esc(n.group)}</li>` : ''; lastGroup = n.group ?? lastGroup; return `${sep}<li><a href="${esc(n.href)}"${n.href === file ? ' aria-current="page"' : ''}>${esc(n.label)}</a></li>`; }).join('\n')}
</ul></details>` : '';
  const back = backLink && safe(backLink.href) ? `<a href="${esc(backLink.href)}">← ${esc(backLink.label)}</a> · ` : '';
  const stats = D.stats ?? { resources: 0, links: 0 };
  const notes = [
    ...(D.notes ?? []),
    ...(D.has?.folds ? ['At the Overview and Standard detail levels a resource that exists only as a part of another one (a network interface, a disk, an extension) is counted on that resource as "+n" instead of being drawn. Full detail draws every one.'] : []),
    `The diagram never draws more than ${D.opts.maxNodes} resources at once, and at most ${D.opts.perBox} per box until you ask for more. A dashed "more" tile says how many are waiting: select it, open fewer boxes, or filter.`,
    'A link is read from configuration. It shows what is configured, not that traffic can or does flow.',
  ];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${ATLAS_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(generator ?? 'SpartanAtlas')}">
<meta name="description" content="${esc(`${title}: ${stats.resources} resources and ${stats.links} links, interactive and offline.`)}">
${iconDataUri && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(iconDataUri) ? `<link rel="icon" type="image/png" href="${iconDataUri}">\n` : ''}<title>${esc(title)}</title>
<style>${CSS}${colourCss ? `\n  :root { ${colourCss} }\n  @media (prefers-color-scheme: dark) { :root { ${colourCss} } }\n` : ''}</style>
</head>
<body>
<div id="app">
<header class="top">
  <span class="brand"><img id="brand-img" alt="" hidden><span><span class="brand-name">SpartanAtlas</span><span class="brand-tag">Atlas view</span></span></span>
  <div class="titles">
    <h1>${esc(title)}</h1>
    <p>${back}${esc(D.sub ?? '')}</p>
  </div>
  ${navHtml}
</header>
<div class="bar" role="toolbar" aria-label="Diagram controls">
  <div class="grp" role="group" aria-label="Detail level"><span class="lbl">Detail</span>
    <button type="button" id="d-overview" aria-pressed="false" title="Boxes closed, with counts by category">Overview</button>
    <button type="button" id="d-standard" aria-pressed="false" title="Resources drawn; parts such as interfaces and disks counted on their resource">Standard</button>
    <button type="button" id="d-full" aria-pressed="false" title="Every resource drawn">Full</button>
  </div>
  <div class="grp" role="group" aria-label="Overlays"><span class="lbl">Overlays</span>
    <button type="button" id="o-security" aria-pressed="false" title="Mark resources with a reported security finding or a potential exposure">Security</button>
    <button type="button" id="o-change" aria-pressed="false" title="Mark what was added, modified or removed since the earlier inventory">Changes</button>
    <button type="button" id="o-cost" aria-pressed="false" title="Show the cost read for each resource, per currency">Cost</button>
    <button type="button" id="o-cross" aria-pressed="false" title="Bring out the links that cross a boundary">Cross-boundary links</button>
  </div>
  <div class="grp" role="group" aria-label="Boxes"><span class="lbl">Boxes</span>
    <button type="button" id="b-open">Open all</button>
    <button type="button" id="b-close">Close all</button>
  </div>
  <div class="grp" role="group" aria-label="Layout"><span class="lbl">Layout</span>
    <button type="button" id="l-save" title="Download the positions you moved, the open boxes and the view as a file">Save layout</button>
    <button type="button" id="l-load" title="Read a layout file from this computer">Load layout</button>
    <button type="button" id="l-reset" title="Back to the automatic layout">Reset layout</button>
    <input type="file" id="l-file" accept=".json,application/json" hidden aria-label="Layout file">
  </div>
</div>
<div class="work">
  <div class="stage" id="stage">
    <svg id="cv" class="canvas" tabindex="0" role="group" aria-label="${esc(`${title}. Diagram: use the arrow keys to move, plus and minus to zoom, Tab to reach each box and resource.`)}">
      <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>
      <g id="vp"><g id="g-boxes"></g><g id="g-links"></g><g id="g-nodes"></g><g id="g-top"></g></g>
    </svg>
    <p id="status" role="status" aria-live="polite"></p>
    <div class="zoom" role="group" aria-label="Zoom">
      <button type="button" id="z-out" aria-label="Zoom out" title="Zoom out (-)">−</button>
      <button type="button" id="z-in" aria-label="Zoom in" title="Zoom in (+)">+</button>
      <button type="button" id="z-fit" title="Fit the whole diagram (0)">Fit</button>
      <button type="button" id="z-full" aria-pressed="false" title="Full screen (f)">Full screen</button>
    </div>
  </div>
  <aside class="side" aria-label="Find, details and legend">
    <div class="tabs" role="tablist">
      <button type="button" role="tab" id="tab-find" aria-controls="p-find" aria-selected="true">Find</button>
      <button type="button" role="tab" id="tab-sel" aria-controls="p-sel" aria-selected="false" tabindex="-1">Selected</button>
      <button type="button" role="tab" id="tab-legend" aria-controls="p-legend" aria-selected="false" tabindex="-1">Legend</button>
    </div>
    <div class="pane" id="p-find" role="tabpanel" aria-labelledby="tab-find">
      <label for="q">Search name, type, ID or tag</label><input type="search" id="q" autocomplete="off" spellcheck="false">
      <div class="two">
        <div><label for="f-cat">Category</label><select id="f-cat"></select></div>
        <div><label for="f-type">Type</label><select id="f-type"></select></div>
        <div><label for="f-acc">${esc(D.terms.Account)}</label><select id="f-acc"></select></div>
        <div><label for="f-grp">${esc(D.terms.Group)}</label><select id="f-grp"></select></div>
        <div><label for="f-reg">Region</label><select id="f-reg"></select></div>
        <div><label for="f-tag">Tag</label><select id="f-tag"></select></div>
        <div><label for="f-sev">Findings</label><select id="f-sev"><option value="">Any</option><option value="any">Has findings</option><option value="marked">Has a security marker</option><option value="3">High</option><option value="2">Medium or higher</option><option value="1">Low or higher</option></select></div>
      </div>
      <details class="more"><summary>Links to draw</summary>
        <label class="check"><input type="checkbox" id="l-ref" checked> Read from a reference field</label>
        <label class="check"><input type="checkbox" id="l-inf" checked> Inferred</label>
        <label class="check"><input type="checkbox" id="l-out" checked> To resources that are not in the inventory</label>
        <div><label for="l-kind">Kind of link</label><select id="l-kind"></select></div>
      </details>
      <p><button type="button" id="f-reset">Clear filters</button></p>
      <p class="muted small" id="count" role="status" aria-live="polite"></p>
      <div id="results" aria-label="Matching resources"></div>
    </div>
    <div class="pane" id="p-sel" role="tabpanel" aria-labelledby="tab-sel" hidden></div>
    <div class="pane" id="p-legend" role="tabpanel" aria-labelledby="tab-legend" hidden>
      <h3>Boxes and resources</h3>
      <ul class="legend">
        <li>${legendSwatch('<rect x="2" y="3" width="60" height="20" rx="5" fill="var(--box)" stroke="var(--line)"/><rect x="2" y="6" width="4" height="14" rx="2" fill="var(--accent)"/>')}<span>A closed box: its name, how many resources it holds and how many of each category. Select it to open it.</span></li>
        <li>${legendSwatch('<rect x="2" y="3" width="60" height="20" rx="5" fill="var(--box)" stroke="var(--line)"/><rect x="2" y="6" width="3" height="14" rx="1.5" fill="var(--c-compute)"/>')}<span>A resource. The stripe and the small shape show its category; its type is written under its name.</span></li>
        <li>${legendSwatch('<rect x="2" y="3" width="60" height="20" rx="5" fill="var(--box-2)" stroke="var(--line)" stroke-dasharray="4 3"/>')}<span>Not in this inventory: named by a link, but not read.</span></li>
        <li>${legendSwatch('<rect x="2" y="3" width="60" height="20" rx="5" fill="none" stroke="var(--muted)" stroke-dasharray="5 4"/>')}<span>"n more": resources waiting behind the size guard. Select it to draw the next ones, or filter.</span></li>
        <li>${legendSwatch('<rect x="18" y="6" width="28" height="14" rx="4" fill="var(--head)" stroke="var(--line)"/><text x="32" y="16.5" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--muted)">+2</text>')}<span>Parts folded into this resource at this detail level.</span></li>
      </ul>
      <h3>Categories</h3>
      <ul class="legend">
${CATEGORY_ORDER.map((c) => `        <li>${legendSwatch(`<rect x="24" y="5" width="16" height="16" rx="3" fill="var(--c-${c})"/>`)}<span>${c[0].toUpperCase() + c.slice(1)}</span></li>`).join('\n')}
      </ul>
      <h3>Links</h3>
      <ul class="legend">
        <li>${legendSwatch('<path d="M4 13H58" stroke="var(--wire)" stroke-width="1.6" fill="none"/><path d="M52 9l8 4-8 4z" fill="var(--wire)"/>')}<span>Read from a reference field of the inventory.</span></li>
        <li>${legendSwatch('<path d="M4 13H58" stroke="var(--wire)" stroke-width="1.6" stroke-dasharray="6 4" fill="none"/>')}<span>Inferred. The link says why.</span></li>
        <li>${legendSwatch('<path d="M4 13H58" stroke="var(--wire)" stroke-width="1.6" stroke-dasharray="2 4" fill="none"/>')}<span>One end is not in this inventory.</span></li>
        <li>${legendSwatch('<path d="M4 13H58" stroke="var(--wire)" stroke-width="1.6" fill="none"/><circle cx="32" cy="13" r="8" fill="var(--panel)" stroke="var(--wire)"/><text x="32" y="16.5" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--fg)">7</text>')}<span>Several links drawn as one line, with how many. Open the boxes at its ends to see each.</span></li>
        <li>${legendSwatch('<path d="M4 13H58" stroke="var(--cross)" stroke-width="2" fill="none"/><path d="M32 7l6 6-6 6-6-6z" fill="var(--canvas)" stroke="var(--cross)" stroke-width="1.6"/>')}<span>Cross-boundary overlay: the link crosses ${esc(D.terms.Groups.toLowerCase())}. A filled diamond: it crosses ${esc(D.terms.Accounts.toLowerCase())}.</span></li>
      </ul>
      <h3>Security overlay</h3>
      <ul class="legend">
        <li>${legendSwatch('<rect x="18" y="5" width="28" height="15" rx="7.5" fill="var(--high)"/><text x="32" y="16" text-anchor="middle" font-size="10" font-weight="700" fill="var(--panel)">▲H</text>')}<span>▲ in a solid pill: a security finding reported by a provider service.</span></li>
        <li>${legendSwatch('<rect x="18" y="5" width="28" height="15" rx="7.5" fill="var(--box)" stroke="var(--high)" stroke-dasharray="3 2" stroke-width="1.4"/><text x="32" y="16" text-anchor="middle" font-size="10" font-weight="700" fill="var(--high)">△H</text>')}<span>△ in a dashed pill: ${esc(POTENTIAL_WORDING)}.</span></li>
      </ul>
      <p class="note">The letter is the highest severity: H high, M medium, L low, I informational.</p>
      <h3>Change overlay</h3>
      <ul class="legend">
        <li>${legendSwatch('<circle cx="32" cy="13" r="9" fill="var(--box)" stroke="var(--add)" stroke-width="2"/><text x="32" y="17.4" text-anchor="middle" font-size="13" font-weight="800" fill="var(--add)">+</text>')}<span>Added since the earlier inventory (solid outline).</span></li>
        <li>${legendSwatch('<circle cx="32" cy="13" r="9" fill="var(--box)" stroke="var(--mod)" stroke-width="2"/><text x="32" y="17.4" text-anchor="middle" font-size="13" font-weight="800" fill="var(--mod)">~</text>')}<span>Modified (long-dash outline).</span></li>
        <li>${legendSwatch('<circle cx="32" cy="13" r="9" fill="var(--box)" stroke="var(--rem)" stroke-width="2"/><text x="32" y="17.4" text-anchor="middle" font-size="13" font-weight="800" fill="var(--rem)">−</text>')}<span>Removed: drawn in its own box, name struck through.</span></li>
      </ul>
      <p class="note">A resource that could not be compared, because one of the inventories did not read its part of the environment, is not marked either way.</p>
      <h3>Cost overlay</h3>
      <p class="note">Each resource shows the cost read for it, in its own currency. Amounts in different currencies are never added together or compared. A resource without a cost reading shows none; that does not mean it costs nothing.</p>
      <h3>Notes</h3>
${notes.map((n) => `      <p class="note">${esc(n)}</p>`).join('\n')}
      <p class="note" id="layout-note" hidden></p>
      <h3>Layout</h3>
      <p class="note">Drag a resource, a closed box or the heading of an open box to move it. What you move is remembered in this browser for this diagram. "Save layout" writes a file you can keep; <code>render --layout &lt;file&gt;</code> applies it when the diagram is regenerated.</p>
      <h3>Keyboard</h3>
      <p class="note"><kbd>Tab</kbd> to each box and resource, <kbd>Enter</kbd> to select or open. Arrow keys move the view (<kbd>Shift</kbd> for larger steps), <kbd>+</kbd> <kbd>−</kbd> zoom, <kbd>0</kbd> fits, <kbd>f</kbd> full screen, <kbd>/</kbd> search, <kbd>Esc</kbd> clears the selection. <kbd>Alt</kbd>+<kbd>I</kbd> <kbd>J</kbd> <kbd>K</kbd> <kbd>L</kbd> move the focused card or box.</p>
    </div>
  </aside>
</div>
</div>
<noscript><p>This diagram is drawn by a script that is part of this page. Nothing is loaded from elsewhere. Allow scripts for this local file to see it; the resource details and the reports beside it work without scripts.</p></noscript>
<script type="application/json" id="atlas-data">${embedJson(D)}</script>
<script>${ATLAS_SCRIPT}</script>
</body>
</html>
`;
}

/** The first layout of a scene, as the page computes it on opening. For tests and for callers that report sizes. */
export function firstLayout(scene) {
  return KERNEL.layout(scene, { detail: scene.layout?.detail ?? scene.opts.detail, collapsed: scene.layout?.collapsed ?? {}, pos: scene.layout?.pos ?? {}, maxNodes: scene.opts.maxNodes, perBox: scene.opts.perBox, ov: scene.opts.ov });
}
