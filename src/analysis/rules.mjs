// User-defined rules: a local JSON file of the reader's own checks, evaluated on the
// resources of an inventory. The results are findings with the source "user-rule"
// and the certainty "potential".
//
// What a rule can do is deliberately small:
//   - `when` is a fixed expression tree over the fields of one resource
//   - the operators are a closed list; there is no code, no eval, no template and
//     no regular expression
//   - a field is named by a dotted path of plain segments; it is read with own-
//     property lookups only, and "__proto__", "constructor" and "prototype" are
//     refused wherever they appear
//   - file size, number of rules, depth and size of an expression, and the length of
//     every text are capped
//   - the value shown as evidence passes through redact() first
//
// These are the user's own rules. A rule that finds nothing does not show that a
// resource is compliant with any standard, and nothing here is a certification.

import { readFileSync, statSync } from 'node:fs';
import { redact, SECRET_MARK } from '../report/facts.mjs';
import { profileOf } from '../providers/registry.mjs';

export const RULES_SCHEMA = 'spartanatlas.rules/v1';
export const RULE_SOURCE = 'user-rule';
export const RULE_KIND = 'user-rule';
export const OPERATORS = ['equals', 'notEquals', 'in', 'exists', 'notExists', 'contains', 'startsWith', 'greaterThan', 'lessThan', 'anyOf', 'allOf', 'not'];
export const RULE_LIMITS = Object.freeze({ fileBytes: 1024 * 1024, rules: 500, sets: 100, depth: 8, nodes: 200, text: 500, pathChars: 200, pathSegments: 12, listItems: 100, findings: 20000, evidenceChars: 200 });
const SEVERITIES = ['high', 'medium', 'low', 'info'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const LEAF_OPS = ['equals', 'notEquals', 'in', 'exists', 'notExists', 'contains', 'startsWith', 'greaterThan', 'lessThan'];
const NEEDS_VALUE = ['equals', 'notEquals', 'in', 'contains', 'startsWith', 'greaterThan', 'lessThan'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lower = (v) => String(v).toLowerCase();
// eslint-disable-next-line no-control-regex
const hasControl = (s) => /[\u0000-\u001f\u007f]/.test(s);
const isScalar = (v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

export class RulesError extends Error {
  constructor(message, problems = []) { super(message); this.name = 'RulesError'; this.code = 'SA_RULES_INVALID'; this.problems = problems; }
}

/** A dotted path as its segments, or a sentence saying what is wrong with it. */
export function parsePath(path) {
  if (typeof path !== 'string' || !path) return { error: 'must be a dotted property path, for example "properties.minimumTlsVersion".' };
  if (path.length > RULE_LIMITS.pathChars) return { error: `is longer than ${RULE_LIMITS.pathChars} characters.` };
  const segments = path.split('.');
  if (segments.length > RULE_LIMITS.pathSegments) return { error: `has more than ${RULE_LIMITS.pathSegments} parts.` };
  for (const s of segments) {
    if (!SEGMENT.test(s)) return { error: 'may hold letters, digits, "_" and "-" only, joined by dots. Brackets, quotes, wildcards and expressions are not supported.' };
    if (FORBIDDEN_SEGMENTS.has(s)) return { error: `must not name "${s}".` };
  }
  return { segments };
}

/**
 * Check a parsed rule file.
 * @returns {{ problems: string[], rules: object[], sets: Map<string, { title, rules: string[] }>, name: string|null }}
 */
export function validateRules(file) {
  const problems = [];
  const bad = (where, message) => problems.push(`${where}: ${message}`);
  const text = (v, where, { optional = false, max = RULE_LIMITS.text } = {}) => {
    if (v === undefined && optional) return true;
    if (typeof v !== 'string' || !v.trim()) { bad(where, 'must be a non-empty text value.'); return false; }
    if (v.length > max) { bad(where, `is longer than ${max} characters.`); return false; }
    if (hasControl(v)) { bad(where, 'must not contain control characters.'); return false; }
    return true;
  };
  const known = (obj, allowed, where) => {
    for (const key of Object.keys(obj)) if (!allowed.includes(key)) bad(`${where}.${String(key).slice(0, 40)}`, `is not a known setting here. Known: ${allowed.join(', ')}.`);
  };
  const out = { problems, rules: [], sets: new Map(), name: null };
  if (!isObject(file)) { bad('(top level)', 'the rule file must be a JSON object.'); return out; }
  known(file, ['$schema', 'schema', 'name', 'description', 'rules', 'ruleSets'], '(top level)');
  if (file.schema !== RULES_SCHEMA) bad('schema', `must be "${RULES_SCHEMA}".`);
  if (text(file.name, 'name', { optional: true })) out.name = file.name ?? null;
  text(file.description, 'description', { optional: true, max: 2000 });
  if (!Array.isArray(file.rules)) { bad('rules', 'must be a list of rules.'); return out; }
  if (file.rules.length > RULE_LIMITS.rules) { bad('rules', `holds more than ${RULE_LIMITS.rules} rules.`); return out; }

  const scalar = (v, where) => {
    if (!isScalar(v)) { bad(where, 'must be a text, a number, true or false.'); return false; }
    if (typeof v === 'string' && (v.length > RULE_LIMITS.text || hasControl(v))) { bad(where, `must be at most ${RULE_LIMITS.text} characters, without control characters.`); return false; }
    return true;
  };
  const checkExpression = (e, where, depth, budget) => {
    if (++budget.nodes > RULE_LIMITS.nodes) { if (budget.nodes === RULE_LIMITS.nodes + 1) bad(where, `the expression has more than ${RULE_LIMITS.nodes} parts.`); return; }
    if (depth > RULE_LIMITS.depth) { bad(where, `is nested more than ${RULE_LIMITS.depth} levels deep.`); return; }
    if (!isObject(e)) { bad(where, 'must be an object with an "op".'); return; }
    if (typeof e.op !== 'string' || !OPERATORS.includes(e.op)) { bad(`${where}.op`, `must be one of: ${OPERATORS.join(', ')}.`); return; }
    if (e.op === 'anyOf' || e.op === 'allOf') {
      known(e, ['op', 'conditions'], where);
      if (!Array.isArray(e.conditions) || !e.conditions.length) { bad(`${where}.conditions`, 'must be a list with at least one condition.'); return; }
      if (e.conditions.length > RULE_LIMITS.listItems) { bad(`${where}.conditions`, `holds more than ${RULE_LIMITS.listItems} conditions.`); return; }
      e.conditions.forEach((c, i) => checkExpression(c, `${where}.conditions[${i}]`, depth + 1, budget));
      return;
    }
    if (e.op === 'not') {
      known(e, ['op', 'condition'], where);
      if (e.condition === undefined) { bad(`${where}.condition`, 'is missing: "not" takes one condition.'); return; }
      checkExpression(e.condition, `${where}.condition`, depth + 1, budget);
      return;
    }
    known(e, ['op', 'path', 'value'], where);
    const p = parsePath(e.path);
    if (p.error) bad(`${where}.path`, p.error);
    if (NEEDS_VALUE.includes(e.op)) {
      if (e.value === undefined) bad(`${where}.value`, `is missing: "${e.op}" compares with a value.`);
      else if (e.op === 'in') {
        if (!Array.isArray(e.value) || !e.value.length) bad(`${where}.value`, '"in" takes a list of values.');
        else if (e.value.length > RULE_LIMITS.listItems) bad(`${where}.value`, `holds more than ${RULE_LIMITS.listItems} values.`);
        else e.value.forEach((v, i) => scalar(v, `${where}.value[${i}]`));
      } else if (e.op === 'greaterThan' || e.op === 'lessThan') {
        if (!(typeof e.value === 'number' && Number.isFinite(e.value))) bad(`${where}.value`, `"${e.op}" compares numbers: give a number.`);
      } else if (e.op === 'contains' || e.op === 'startsWith') {
        if (typeof e.value !== 'string' || !e.value) bad(`${where}.value`, `"${e.op}" takes a non-empty text.`);
        else scalar(e.value, `${where}.value`);
      } else scalar(e.value, `${where}.value`);
    } else if (e.value !== undefined) bad(`${where}.value`, `"${e.op}" takes no value.`);
  };
  const stringList = (v, where) => {
    const list = typeof v === 'string' ? [v] : v;
    if (!Array.isArray(list) || !list.length || list.length > RULE_LIMITS.listItems) { bad(where, 'must be a text or a short list of texts.'); return null; }
    return list.every((x, i) => text(x, `${where}[${i}]`, { max: 200 })) ? list.map(lower) : null;
  };

  const ids = new Set();
  file.rules.forEach((r, i) => {
    const where = `rules[${i}]`;
    if (!isObject(r)) return bad(where, 'must be an object.');
    known(r, ['id', 'title', 'description', 'severity', 'appliesTo', 'when'], where);
    const at = typeof r.id === 'string' && ID.test(r.id) ? `rule "${r.id}"` : where;
    if (typeof r.id !== 'string' || !ID.test(r.id)) bad(`${where}.id`, 'must be 1 to 64 letters, digits, ".", "_" or "-", starting with a letter or digit.');
    else if (ids.has(lower(r.id))) bad(`${where}.id`, `"${r.id}" is used by more than one rule.`);
    else ids.add(lower(r.id));
    text(r.title, `${at}.title`);
    text(r.description, `${at}.description`, { optional: true, max: 2000 });
    if (!SEVERITIES.includes(r.severity)) bad(`${at}.severity`, `must be one of: ${SEVERITIES.join(', ')}.`);
    const applies = { type: null, category: null, tag: null };
    if (r.appliesTo !== undefined) {
      if (!isObject(r.appliesTo)) bad(`${at}.appliesTo`, 'must be an object with "type", "category" or "tag".');
      else {
        known(r.appliesTo, ['type', 'category', 'tag'], `${at}.appliesTo`);
        if (r.appliesTo.type !== undefined) applies.type = stringList(r.appliesTo.type, `${at}.appliesTo.type`);
        if (r.appliesTo.category !== undefined) applies.category = stringList(r.appliesTo.category, `${at}.appliesTo.category`);
        if (r.appliesTo.tag !== undefined) {
          const tag = r.appliesTo.tag;
          if (!isObject(tag) || !Object.keys(tag).length || Object.keys(tag).length > 20) bad(`${at}.appliesTo.tag`, 'must be an object of tag names, each with the value it must have or true for any value, for example { "env": "prod" }.');
          else {
            applies.tag = [];
            for (const name of Object.keys(tag)) {
              const v = tag[name];
              if (FORBIDDEN_SEGMENTS.has(name) || !name || name.length > 256 || hasControl(name)) bad(`${at}.appliesTo.tag`, 'holds a tag name that cannot be used.');
              else if (!(v === true || (typeof v === 'string' && v.length <= 256 && !hasControl(v)))) bad(`${at}.appliesTo.tag.${name.slice(0, 40)}`, 'must be a text value, or true for any value.');
              else applies.tag.push([lower(name), v === true ? true : lower(v)]);
            }
          }
        }
      }
    }
    if (r.when === undefined) bad(`${at}.when`, 'is missing: it says when the rule reports a finding.');
    else checkExpression(r.when, `${at}.when`, 1, { nodes: 0 });
    out.rules.push({ id: r.id, title: r.title, description: r.description ?? null, severity: r.severity, applies, when: r.when });
  });

  if (file.ruleSets !== undefined) {
    if (!isObject(file.ruleSets) || Object.keys(file.ruleSets).length > RULE_LIMITS.sets) bad('ruleSets', `must be an object of at most ${RULE_LIMITS.sets} named sets.`);
    else {
      for (const name of Object.keys(file.ruleSets)) {
        const set = file.ruleSets[name];
        const where = `ruleSets.${name.slice(0, 64)}`;
        if (!ID.test(name)) { bad(where, 'a set name has letters, digits, ".", "_" and "-" only.'); continue; }
        if (!isObject(set)) { bad(where, 'must be an object with "rules".'); continue; }
        known(set, ['title', 'description', 'rules'], where);
        text(set.title, `${where}.title`, { optional: true });
        text(set.description, `${where}.description`, { optional: true, max: 2000 });
        if (!Array.isArray(set.rules) || !set.rules.length) { bad(`${where}.rules`, 'must list the IDs of the rules in the set.'); continue; }
        const unknown = set.rules.filter((id) => typeof id !== 'string' || !ids.has(lower(id)));
        if (unknown.length) bad(`${where}.rules`, `names ${unknown.length} rule ID(s) that this file does not define.`);
        else out.sets.set(lower(name), { name, title: set.title ?? name, rules: set.rules.map(lower) });
      }
    }
  }
  return out;
}

/**
 * Read and check a rule file.
 * @returns {{ name, rules, sets }}
 * @throws RulesError with every problem listed; a JSON error gives the position only, never the text
 */
export function loadRules(path, { shown = path } = {}) {
  let size;
  try { size = statSync(path); } catch { throw new RulesError(`Rule file not found: ${shown}`); }
  if (!size.isFile()) throw new RulesError(`${shown} is not a file.`);
  if (size.size > RULE_LIMITS.fileBytes) throw new RulesError(`${shown} is larger than ${RULE_LIMITS.fileBytes / 1024} KB, which is too large for a rule file.`);
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')); } catch (err) {
    const where = /position (\d+)/.exec(err.message)?.[1];
    throw new RulesError(`${shown} is not valid JSON${where ? ` (near character ${where})` : ''}.`);
  }
  const res = validateRules(parsed);
  if (res.problems.length) throw new RulesError(`${shown} is not a valid rule file (${RULES_SCHEMA}):\n  - ${res.problems.slice(0, 40).join('\n  - ')}${res.problems.length > 40 ? `\n  - and ${res.problems.length - 40} more` : ''}`, res.problems);
  return { name: res.name, rules: res.rules, sets: res.sets };
}

// ---------------------------------------------------------------- evaluation

/** The value at a path, by own properties only. Tag names (the part after "tags") compare without case. */
export function readPath(target, segments) {
  let value = target;
  for (let i = 0; i < segments.length; i++) {
    const key = segments[i];
    if (value === null || value === undefined || typeof value !== 'object') return undefined;
    if (FORBIDDEN_SEGMENTS.has(key)) return undefined;
    if (Array.isArray(value)) {
      if (!/^(0|[1-9][0-9]{0,5})$/.test(key)) return undefined;
      value = value[Number(key)];
    } else if (Object.hasOwn(value, key)) {
      value = value[key];
    } else if (i > 0 && lower(segments[i - 1]) === 'tags') {
      const hit = Object.keys(value).find((k) => lower(k) === lower(key));
      value = hit === undefined ? undefined : value[hit];
    } else return undefined;
  }
  return value;
}

const present = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
const same = (a, b) => (typeof a === 'string' && typeof b === 'string' ? lower(a) === lower(b) : (typeof a === typeof b ? a === b : isScalar(a) && isScalar(b) && lower(a) === lower(b)));
const numberOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);

/**
 * Is the condition true for this resource? A comparison with a field the resource
 * does not have is false (use notExists to find a missing field).
 * `used` collects the paths that were read, for the evidence.
 */
export function evaluate(expression, target, used = []) {
  const e = expression;
  if (e.op === 'allOf') return e.conditions.every((c) => evaluate(c, target, used));
  if (e.op === 'anyOf') return e.conditions.some((c) => evaluate(c, target, used));
  if (e.op === 'not') return !evaluate(e.condition, target, used);
  if (!LEAF_OPS.includes(e.op)) return false;
  const { segments } = parsePath(e.path);
  if (!segments) return false;
  const actual = readPath(target, segments);
  if (!used.includes(e.path)) used.push(e.path);
  switch (e.op) {
    case 'exists': return present(actual);
    case 'notExists': return !present(actual);
    case 'equals': return present(actual) || actual === false || actual === 0 ? (isScalar(actual) && same(actual, e.value)) : false;
    case 'notEquals': return isScalar(actual) && actual !== '' ? !same(actual, e.value) : false;
    case 'in': return isScalar(actual) && actual !== '' ? e.value.some((v) => same(actual, v)) : false;
    case 'contains':
      if (typeof actual === 'string') return lower(actual).includes(lower(e.value));
      if (Array.isArray(actual)) return actual.some((x) => isScalar(x) && same(x, e.value));
      return false;
    case 'startsWith': return typeof actual === 'string' && lower(actual).startsWith(lower(e.value));
    case 'greaterThan': { const n = numberOf(actual); return n !== null && n > e.value; }
    case 'lessThan': { const n = numberOf(actual); return n !== null && n < e.value; }
    default: return false;
  }
}

const tagsOf = (node, record) => (isObject(record?.tags) ? record.tags : isObject(node?.details?.tags) ? node.details.tags : {});

/** What a rule sees of one resource: its inventory record, with a few neutral fields that every provider has. */
export function ruleTarget(node, record) {
  const base = isObject(record) ? record : {};
  return {
    ...base,
    name: node.name ?? base.name,
    type: lower(node.type ?? base.type ?? ''),
    typeLabel: node.typeLabel ?? null,
    category: node.category ?? null,
    region: node.scope?.region ?? null,
    group: node.scope?.group ?? null,
    account: node.scope?.account ?? null,
    tags: tagsOf(node, record),
  };
}

function applies(rule, node, target) {
  const a = rule.applies;
  if (a.type && !a.type.includes(lower(node.type ?? ''))) return false;
  if (a.category && !a.category.includes(lower(node.category ?? ''))) return false;
  if (a.tag) {
    const tags = Object.entries(target.tags ?? {}).map(([k, v]) => [lower(k), lower(v ?? '')]);
    for (const [name, want] of a.tag) {
      const hit = tags.find(([k]) => k === name);
      if (!hit || (want !== true && hit[1] !== want)) return false;
    }
  }
  return true;
}

const shownValue = (v) => {
  if (v === undefined || v === null || v === '') return 'not set';
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return text.length > RULE_LIMITS.evidenceChars ? `${text.slice(0, RULE_LIMITS.evidenceChars)}…` : text;
};

/**
 * Evaluate rules on the resolved resources of a graph.
 * @param graph      a SpartanAtlas graph
 * @param inventory  the parsed inventory (for the full records); optional
 * @param ruleFile   the result of loadRules or validateRules
 * @param o.set      evaluate only the rules of this named set
 * @returns {{ findings: object[], evaluated: number, rules: number, capped: boolean, set: string|null, name: string|null }}
 * @throws RulesError when the set is not defined
 */
export function evaluateRules(graph, inventory, ruleFile, { set = null } = {}) {
  let rules = ruleFile.rules;
  if (set !== null && set !== undefined) {
    const chosen = ruleFile.sets.get(lower(set));
    if (!chosen) throw new RulesError(`The rule file defines no rule set named "${String(set).slice(0, 64)}".${ruleFile.sets.size ? ` Sets: ${[...ruleFile.sets.values()].map((s) => s.name).join(', ')}.` : ' It defines no sets.'}`);
    rules = rules.filter((r) => chosen.rules.includes(lower(r.id)));
  }
  const profile = profileOf(graph);
  let records = new Map();
  try { if (inventory && Array.isArray(inventory.resources)) records = profile.inventory.recordsByNode(graph, inventory); } catch { records = new Map(); }
  const source = graph.sources?.[0]?.id ?? 'src-1';
  const findings = [];
  let evaluated = 0;
  let capped = false;
  for (const node of graph.nodes ?? []) {
    if (node.status !== 'resolved') continue;
    const record = records.get(node.id);
    const target = ruleTarget(node, record);
    let shown = null;
    for (const rule of rules) {
      if (!applies(rule, node, target)) continue;
      evaluated++;
      const used = [];
      if (!evaluate(rule.when, target, used)) continue;
      if (findings.length >= RULE_LIMITS.findings) { capped = true; break; }
      // The evidence shows the value after secrets were replaced, never the raw one.
      shown ??= redact(target).value;
      const evidence = used.slice(0, 6).map((path) => {
        const value = shownValue(readPath(shown, parsePath(path).segments ?? []));
        return { source, field: path, value: value === SECRET_MARK ? SECRET_MARK : value };
      });
      findings.push({
        id: `${RULE_SOURCE}:${rule.id}:${node.id}`,
        node: node.id,
        target: node.nativeId ?? node.id,
        source: RULE_SOURCE,
        kind: RULE_KIND,
        check: rule.id,
        rule: rule.id,
        category: 'Your own rule',
        severity: rule.severity,
        certainty: 'potential',
        title: rule.title,
        detail: `Rule ${rule.id}${ruleFile.name ? ` (${ruleFile.name})` : ''}: ${evidence.map((x) => `${x.field} is ${x.value}`).join('; ')}.${rule.description ? ` ${rule.description}` : ''}`,
        evidence,
      });
    }
    if (capped) break;
  }
  return { findings, evaluated, rules: rules.length, capped, set: set ?? null, name: ruleFile.name ?? null };
}

/** A copy of the graph with the findings of the rules added after its own. Earlier user-rule findings are replaced. */
export function withRuleFindings(graph, result) {
  return { ...graph, findings: [...(graph.findings ?? []).filter((f) => f.source !== RULE_SOURCE), ...result.findings] };
}

/** One line saying what the rules did, for a command's output. */
export function rulesSummary(result) {
  return `Your own rules${result.name ? ` (${result.name})` : ''}${result.set ? `, set ${result.set}` : ''}: ${result.rules} rule(s), ${result.findings.length} finding(s)${result.capped ? ` (stopped at ${RULE_LIMITS.findings})` : ''}. These are your organisation's own checks, shown as potential findings; they are not a compliance certification.`;
}
