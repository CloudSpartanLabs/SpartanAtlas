// What a user can hand to the atlas diagrams: a diagram template, a saved layout
// and a rule that groups resources into applications. All three are untrusted
// input and are checked strictly before anything is drawn.

import { jsonErrorPlace } from '../util/json-error.mjs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { KERNEL, DETAIL_LEVELS } from './atlas-kernel.mjs';
import { CATEGORY_ORDER } from './atlas-scene.mjs';

export const TEMPLATE_FORMAT = 'spartanatlas.diagram-template/v1';

/** Every diagram type `render` can write, in the order of the index page. */
export const DIAGRAM_TYPES = ['overview', 'hierarchy', 'accounts', 'groups', 'resource', 'network', 'identity', 'security', 'dependency', 'cross-boundary', 'applications', 'by-region', 'by-category'];
export const OVERLAYS = ['security', 'change', 'cost', 'crossBoundary'];
export const COLOUR_KEYS = ['accent', ...CATEGORY_ORDER];

/** The template used when none is given. docs/diagrams.md shows it. */
export const DEFAULT_TEMPLATE = Object.freeze({
  format: TEMPLATE_FORMAT,
  title: null,
  diagrams: DIAGRAM_TYPES,
  detail: null, // each diagram's own default: overview for the large ones, standard for the rest
  overlays: { security: false, change: true, cost: false, crossBoundary: false },
  colours: {},
  limits: { maxNodes: 400, perBox: 48 },
  depth: 2,
});

const HEX = /^#[0-9a-fA-F]{6}$/;
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Check a parsed diagram template. Returns { ok: true, template } with every default
 * filled in, or { ok: false, errors: string[] }. Unknown entries are errors, so a
 * misspelled option is never silently ignored.
 */
export function checkTemplate(value) {
  const errors = [];
  if (!plain(value)) return { ok: false, errors: ['A diagram template must hold one JSON object.'] };
  const allowed = ['format', 'title', 'diagrams', 'detail', 'overlays', 'colours', 'limits', 'depth', 'description'];
  for (const k of Object.keys(value)) if (!allowed.includes(k)) errors.push(`Unknown entry "${String(k).slice(0, 40)}". Allowed: ${allowed.join(', ')}.`);
  if (value.format !== TEMPLATE_FORMAT) errors.push(`"format" must be "${TEMPLATE_FORMAT}".`);
  const t = { ...DEFAULT_TEMPLATE, overlays: { ...DEFAULT_TEMPLATE.overlays }, colours: {}, limits: { ...DEFAULT_TEMPLATE.limits } };
  if (own(value, 'title') && value.title !== null) {
    if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 120) errors.push('"title" must be a text of 1 to 120 characters.');
    // Control characters have no place in a title.
    else if (/[\u0000-\u001f\u007f]/.test(value.title)) errors.push('"title" must not hold control characters.');
    else t.title = value.title.trim();
  }
  if (own(value, 'description') && (typeof value.description !== 'string' || value.description.length > 500)) errors.push('"description" must be a text of at most 500 characters.');
  if (own(value, 'diagrams')) {
    if (!Array.isArray(value.diagrams) || !value.diagrams.length || value.diagrams.length > DIAGRAM_TYPES.length) errors.push(`"diagrams" must list one or more of: ${DIAGRAM_TYPES.join(', ')}.`);
    else {
      const bad = value.diagrams.filter((d) => !DIAGRAM_TYPES.includes(d));
      if (bad.length) errors.push(`Unknown diagram type ${bad.map((d) => `"${String(d).slice(0, 40)}"`).join(', ')}. Known: ${DIAGRAM_TYPES.join(', ')}.`);
      else t.diagrams = DIAGRAM_TYPES.filter((d) => value.diagrams.includes(d));
    }
  }
  if (own(value, 'detail') && value.detail !== null) {
    if (!DETAIL_LEVELS.includes(value.detail)) errors.push(`"detail" must be one of: ${DETAIL_LEVELS.join(', ')}.`);
    else t.detail = value.detail;
  }
  if (own(value, 'overlays')) {
    if (!plain(value.overlays)) errors.push('"overlays" must be an object.');
    else for (const [k, v] of Object.entries(value.overlays)) {
      if (!OVERLAYS.includes(k)) errors.push(`Unknown overlay "${String(k).slice(0, 40)}". Known: ${OVERLAYS.join(', ')}.`);
      else if (typeof v !== 'boolean') errors.push(`Overlay "${k}" must be true or false.`);
      else t.overlays[k] = v;
    }
  }
  if (own(value, 'colours')) {
    if (!plain(value.colours)) errors.push('"colours" must be an object.');
    else for (const [k, v] of Object.entries(value.colours)) {
      if (!COLOUR_KEYS.includes(k)) errors.push(`Unknown colour "${String(k).slice(0, 40)}". Known: ${COLOUR_KEYS.join(', ')}.`);
      else if (typeof v !== 'string' || !HEX.test(v)) errors.push(`Colour "${k}" must be a six-digit hex value such as #1d4ed8.`);
      else t.colours[k] = v.toLowerCase();
    }
  }
  if (own(value, 'limits')) {
    if (!plain(value.limits)) errors.push('"limits" must be an object.');
    else for (const [k, v] of Object.entries(value.limits)) {
      const range = { maxNodes: [20, 2000], perBox: [4, 500] }[k];
      if (!range) errors.push(`Unknown limit "${String(k).slice(0, 40)}". Known: maxNodes, perBox.`);
      else if (!Number.isInteger(v) || v < range[0] || v > range[1]) errors.push(`Limit "${k}" must be a whole number from ${range[0]} to ${range[1]}.`);
      else t.limits[k] = v;
    }
  }
  if (own(value, 'depth')) {
    if (!Number.isInteger(value.depth) || value.depth < 1 || value.depth > 6) errors.push('"depth" must be a whole number from 1 to 6.');
    else t.depth = value.depth;
  }
  return errors.length ? { ok: false, errors } : { ok: true, template: t };
}

// ---- Applications by name pattern ---------------------------------------------------

export const PATTERN_LIMITS = { length: 200, nameLength: 256, timeMs: 1500, keyLength: 80 };

/**
 * Check a name pattern before it is run. Besides a length cap and a syntax check it
 * refuses the shapes that make matching take exponential time: a repeated group that
 * itself holds a repetition or an alternative, and back-references.
 * @returns { ok: true } or { ok: false, error }
 */
export function checkPattern(source) {
  if (typeof source !== 'string' || !source.length) return { ok: false, error: 'The name pattern is empty.' };
  if (source.length > PATTERN_LIMITS.length) return { ok: false, error: `The name pattern is longer than ${PATTERN_LIMITS.length} characters.` };
  try { new RegExp(source, 'i'); } catch (err) { return { ok: false, error: `The name pattern is not a valid regular expression: ${err.message}` }; }
  if (/\\[1-9]|\\k</.test(source)) return { ok: false, error: 'The name pattern uses a back-reference, which is not allowed.' };
  // Walk the pattern once, tracking what each open group holds.
  const stack = [];
  const repeatAt = (i) => {
    const c = source[i];
    if (c === '*' || c === '+') return true;
    if (c === '{') { const m = /^\{\d+(,\d*)?\}/.exec(source.slice(i)); return Boolean(m && (m[1] !== undefined || Number(/\d+/.exec(m[0])[0]) > 1)); }
    return false;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') { i++; continue; }
    if (c === '[') { // a character class: skip to its end
      i++; if (source[i] === '^') i++; if (source[i] === ']') i++;
      while (i < source.length && source[i] !== ']') { if (source[i] === '\\') i++; i++; }
      if (repeatAt(i + 1) && stack.length) stack[stack.length - 1].repeats = true;
      continue;
    }
    if (c === '(') { stack.push({ repeats: false, alternatives: false }); continue; }
    if (c === '|' && stack.length) { stack[stack.length - 1].alternatives = true; continue; }
    if (c === ')') {
      const g = stack.pop();
      if (!g) continue;
      const repeated = repeatAt(i + 1);
      if (repeated && (g.repeats || g.alternatives)) return { ok: false, error: 'The name pattern repeats a group that itself holds a repetition or an alternative. That shape can take exponential time, so it is not allowed. Repeat a character class instead, for example [a-z0-9-]+.' };
      if (stack.length && (repeated || g.repeats)) stack[stack.length - 1].repeats = true;
      if (stack.length && g.alternatives) stack[stack.length - 1].alternatives = true;
      continue;
    }
    if (repeatAt(i) && stack.length) stack[stack.length - 1].repeats = true;
  }
  return { ok: true };
}

/**
 * Group names by a pattern. The application of a name is the first capture group
 * when the pattern has one, otherwise the whole match; a name that does not match
 * belongs to no application. Matching ignores case.
 *
 * The pattern runs in a separate context with a time limit, on names cut to a fixed
 * length, so even a pattern the static check missed cannot hang the run.
 * @returns {(string|null)[]} one entry per name
 */
export function groupNamesByPattern(names, source, { timeMs = PATTERN_LIMITS.timeMs } = {}) {
  const check = checkPattern(source);
  if (!check.ok) throw new Error(check.error);
  const input = names.map((n) => String(n ?? '').slice(0, PATTERN_LIMITS.nameLength));
  let out;
  try {
    out = vm.runInNewContext(
      '(function () { var re = new RegExp(source, "i"), out = []; for (var i = 0; i < names.length; i++) { var m = re.exec(names[i]); out.push(m ? String(m[1] !== undefined ? m[1] : m[0]) : null); } return JSON.stringify(out); })()',
      { source, names: input }, { timeout: timeMs },
    );
  } catch (err) {
    if (err?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Error(`The name pattern took longer than ${timeMs} ms to match and was stopped. Use a simpler pattern.`);
    throw new Error(`The name pattern could not be run: ${err.message}`);
  }
  return JSON.parse(out).map((v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, PATTERN_LIMITS.keyLength) : null));
}

/** Application of each node by the value of one tag (the tag name compares without case). Map node id -> value|null. */
export function assignByTag(graph, tagName) {
  const want = String(tagName).toLowerCase();
  const out = new Map();
  for (const n of graph.nodes) {
    if (n.status !== 'resolved') continue;
    const hit = Object.entries(n.details?.tags ?? {}).find(([k]) => k.toLowerCase() === want);
    const v = hit && hit[1] !== null && hit[1] !== undefined ? String(hit[1]).trim().slice(0, PATTERN_LIMITS.keyLength) : '';
    out.set(n.id, v || null);
  }
  return out;
}

/** Application of each node by its name and a pattern. Map node id -> application|null. */
export function assignByPattern(graph, source, opts) {
  const nodes = graph.nodes.filter((n) => n.status === 'resolved');
  const keys = groupNamesByPattern(nodes.map((n) => n.name), source, opts);
  return new Map(nodes.map((n, i) => [n.id, keys[i]]));
}

// ---- Layout files -------------------------------------------------------------------

/**
 * Apply a saved layout to a scene, in place. Positions and collapsed boxes are kept
 * for IDs that still exist; IDs that are gone are dropped and listed; resources that
 * were not in the diagram when the layout was saved are marked `nw` ("new since layout").
 * @param D     the scene
 * @param text  the layout file's text (untrusted)
 * @returns { ok: false, error } or { ok: true, applied, dropped: string[], added: number }
 */
export function applyLayout(D, text, { file = '' } = {}) {
  if (typeof text !== 'string') return { ok: false, error: 'The layout file could not be read.' };
  if (text.length > KERNEL.LIMITS.text) return { ok: false, error: `The layout file is larger than ${Math.round(KERNEL.LIMITS.text / 1048576)} MB.` };
  let value;
  try { value = JSON.parse(text); } catch (err) { return { ok: false, error: `The layout file is not valid JSON${jsonErrorPlace(err)}.` }; }
  const kinds = new Map();
  for (const b of D.B) kinds.set(b.id, 'box');
  for (const n of D.N) if (!n.rb) kinds.set(n.id, 'node');
  const res = KERNEL.checkLayout(value, { diagram: D.id, has: (id) => kinds.get(id) ?? null });
  if (!res.ok) return res;
  const { layout } = res;
  let added = 0;
  if (layout.known) {
    const known = new Set(layout.known);
    for (const n of D.N) if (!n.rb && n.ch !== 'r' && !known.has(n.id)) { n.nw = 1; added++; }
  }
  D.layout = { pos: { ...layout.pos }, collapsed: { ...layout.collapsed }, ...(layout.detail ? { detail: layout.detail } : {}), ...(layout.view ? { view: layout.view } : {}) };
  D.layoutHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  D.layoutNote = { file: String(file).slice(0, 200), applied: res.count, dropped: res.dropped.slice(0, 200), droppedCount: res.dropped.length, added, tracked: Boolean(layout.known) };
  return { ok: true, applied: res.count, dropped: res.dropped, added };
}

/** The diagram a layout file was saved for, or null when the text is not a layout file. Reads nothing else. */
export function layoutDiagramOf(text) {
  try { const v = JSON.parse(text); return plain(v) && v.format === KERNEL.FORMAT && typeof v.diagram === 'string' ? v.diagram : null; } catch { return null; }
}
