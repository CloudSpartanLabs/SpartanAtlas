// Document templates: a local JSON file that says which sections a document holds,
// in which order, under which titles, and how it is laid out.
//
//   { "schema": "spartanatlas.document-template/v1",
//     "name": "...", "description": "...",
//     "title": "...", "subtitle": "...",
//     "profile": "security",                 the profile whose tone and detail it starts from
//     "detail": "summary|standard|full",
//     "classification": "Internal use only",
//     "pageBreaks": "sections|none",
//     "sections": [ "overview",
//                   { "id": "findings", "title": "...", "intro": "...", "tables": ["reported"], "pageBreakBefore": true } ] }
//
// A template is data. Titles and intro text are plain text: they are escaped like
// every other text, so HTML or Markdown in them is shown as typed and never run.
// Validation is strict: an unknown setting, section or value is an error that names
// where it is, so a typing mistake cannot silently drop a section.

import { readFileSync, statSync } from 'node:fs';
import { SECTION_IDS, PROFILE_NAMES, DETAIL_LEVELS } from './sections.mjs';
import { CLASSIFICATION_MAX } from './branding.mjs';

export const TEMPLATE_SCHEMA = 'spartanatlas.document-template/v1';
export const TEMPLATE_LIMITS = Object.freeze({ fileBytes: 256 * 1024, title: 200, subtitle: 400, intro: 4000, sections: 60, tables: 40 });
const PAGE_BREAKS = ['sections', 'none'];
const TABLE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Line breaks are allowed in an intro (they become spaces); other control characters are not.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BREAK = /[\u0000-\u001f\u007f]/;

export class TemplateError extends Error {
  constructor(message, problems = []) { super(message); this.name = 'TemplateError'; this.code = 'SA_TEMPLATE_INVALID'; this.problems = problems; }
}

/**
 * Check a parsed template.
 * @returns {{ problems: string[], template: object|null }}  template: the normalised form when there are no problems
 */
export function validateTemplate(value) {
  const problems = [];
  const bad = (where, message) => problems.push(`${where}: ${message}`);
  if (!isObject(value)) return { problems: ['(top level): the template must be a JSON object.'], template: null };
  const known = (obj, allowed, where) => { for (const key of Object.keys(obj)) if (!allowed.includes(key)) bad(`${where}${String(key).slice(0, 40)}`, `is not a known setting. Known here: ${allowed.join(', ')}.`); };
  const text = (v, where, max, { breaks = false } = {}) => {
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !v.trim()) { bad(where, 'must be a non-empty text value.'); return undefined; }
    if (v.length > max) { bad(where, `is longer than ${max} characters.`); return undefined; }
    if ((breaks ? CONTROL : CONTROL_OR_BREAK).test(v)) { bad(where, 'must not contain control characters.'); return undefined; }
    return breaks ? v.replace(/\s*[\r\n]+\s*/g, ' ').trim() : v.trim();
  };
  const choice = (v, where, allowed) => {
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !allowed.includes(v)) { bad(where, `must be one of: ${allowed.join(', ')}.`); return undefined; }
    return v;
  };
  known(value, ['$schema', 'schema', 'name', 'description', 'title', 'subtitle', 'profile', 'detail', 'classification', 'pageBreaks', 'sections'], '');
  if (value.schema !== TEMPLATE_SCHEMA) bad('schema', `must be "${TEMPLATE_SCHEMA}".`);
  const out = {
    name: text(value.name, 'name', 100) ?? null,
    description: text(value.description, 'description', 1000, { breaks: true }) ?? null,
    title: text(value.title, 'title', TEMPLATE_LIMITS.title) ?? null,
    subtitle: text(value.subtitle, 'subtitle', TEMPLATE_LIMITS.subtitle) ?? null,
    profile: choice(value.profile, 'profile', PROFILE_NAMES) ?? null,
    detail: choice(value.detail, 'detail', DETAIL_LEVELS) ?? null,
    classification: text(value.classification, 'classification', CLASSIFICATION_MAX) ?? null,
    pageBreaks: choice(value.pageBreaks, 'pageBreaks', PAGE_BREAKS) ?? null,
    sections: null, overrides: {}, breakBefore: [], noBreakBefore: [],
  };
  if (value.sections !== undefined) {
    if (!Array.isArray(value.sections) || !value.sections.length) bad('sections', 'must be a list with at least one section.');
    else if (value.sections.length > TEMPLATE_LIMITS.sections) bad('sections', `holds more than ${TEMPLATE_LIMITS.sections} entries.`);
    else {
      out.sections = [];
      value.sections.forEach((entry, i) => {
        const where = `sections[${i}]`;
        const id = typeof entry === 'string' ? entry : isObject(entry) ? entry.id : undefined;
        if (typeof entry !== 'string' && !isObject(entry)) return bad(where, 'must be a section id, or an object with "id".');
        if (typeof id !== 'string' || !SECTION_IDS.includes(id)) return bad(isObject(entry) ? `${where}.id` : where, `is not a section. Sections: ${SECTION_IDS.join(', ')}.`);
        if (out.sections.includes(id)) return bad(where, `the section "${id}" is listed twice.`);
        out.sections.push(id);
        if (!isObject(entry)) return undefined;
        known(entry, ['id', 'title', 'intro', 'tables', 'pageBreakBefore'], `${where}.`);
        const override = {};
        const title = text(entry.title, `${where}.title`, TEMPLATE_LIMITS.title);
        const intro = text(entry.intro, `${where}.intro`, TEMPLATE_LIMITS.intro, { breaks: true });
        if (title) override.title = title;
        if (intro) override.intro = intro;
        if (entry.tables !== undefined) {
          if (!Array.isArray(entry.tables) || entry.tables.length > TEMPLATE_LIMITS.tables || !entry.tables.every((k) => typeof k === 'string' && TABLE_KEY.test(k))) bad(`${where}.tables`, 'must be a list of table names in lower case, for example ["reported", "potential"]. Use [] to leave out every table of the section.');
          else override.tables = [...new Set(entry.tables)];
        }
        if (entry.pageBreakBefore !== undefined) {
          if (typeof entry.pageBreakBefore !== 'boolean') bad(`${where}.pageBreakBefore`, 'must be true or false.');
          else (entry.pageBreakBefore ? out.breakBefore : out.noBreakBefore).push(id);
        }
        if (Object.keys(override).length) out.overrides[id] = override;
        return undefined;
      });
    }
  }
  return { problems, template: problems.length ? null : out };
}

/**
 * Read and check a template file.
 * @throws TemplateError listing every problem; a JSON error gives the position only
 */
export function loadTemplate(path, { shown = path } = {}) {
  let stat;
  try { stat = statSync(path); } catch { throw new TemplateError(`Document template not found: ${shown}`); }
  if (!stat.isFile()) throw new TemplateError(`${shown} is not a file.`);
  if (stat.size > TEMPLATE_LIMITS.fileBytes) throw new TemplateError(`${shown} is too large to be a document template.`);
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')); } catch (err) {
    const where = /position (\d+)/.exec(err.message)?.[1];
    throw new TemplateError(`${shown} is not valid JSON${where ? ` (near character ${where})` : ''}.`);
  }
  const res = validateTemplate(parsed);
  if (res.problems.length) throw new TemplateError(`${shown} is not a valid document template (${TEMPLATE_SCHEMA}):\n  - ${res.problems.join('\n  - ')}`, res.problems);
  return res.template;
}
