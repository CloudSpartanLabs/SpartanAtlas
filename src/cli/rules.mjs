// The user's own rules on the command line: `findings --rules <file>` and
// `document --rules <file>`, or the `rules` block of the configuration file.
// Everything is read from this computer; nothing is run from a rule file.

import { resolve } from 'node:path';
import { localConfig, fromConfigDir, insideDir, outsideFolderText } from '../util/local-config.mjs';
import { loadRules, evaluateRules, withRuleFindings, rulesSummary, RulesError } from '../analysis/rules.mjs';

/**
 * Which rule file applies: --rules, else the configuration's
 * `"rules": { "file": "...", "set": "..." }` (a path there is relative to the file).
 * @returns {{ file: string, set: string|null } | null}
 */
export function rulesOption(values = {}, { cwd = process.cwd(), env = process.env } = {}) {
  if (values.rules) return { file: resolve(cwd, values.rules), shown: values.rules, set: values['rule-set'] ?? null };
  const local = localConfig(values, { cwd, env });
  const r = local?.config?.rules;
  if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.file !== 'string' || !r.file.trim()) return null;
  if (local.implicit && !insideDir(local.baseDir, fromConfigDir(local, r.file))) throw new RulesError(outsideFolderText(local.shown, 'rules.file'));
  return { file: fromConfigDir(local, r.file), shown: `${r.file} (named in ${local.shown})`, set: values['rule-set'] ?? (typeof r.set === 'string' ? r.set : null) };
}

/**
 * The one place where the user's rules meet a graph: the graph a command goes on to
 * analyse, with the findings of the rules added to it. The inventory is not changed and
 * nothing is stored: the findings exist only in this copy of the graph.
 * @param loaded  { graph, inventory, ... } as `load` returns it
 * @param option  { file, shown?, set } from rulesOption()
 * @returns `loaded` with `graph` replaced and `rules` set to the evaluation result
 * @throws RulesError when the rule file cannot be used
 */
export function graphWithUserRules(loaded, option) {
  const file = loadRules(option.file, { shown: option.shown ?? option.file });
  // In a narrowed graph the linked resources outside the selection are context only: rules skip them.
  const members = loaded.graph.selection ? new Set((loaded.graph.groups ?? []).flatMap((g) => g.members ?? [])) : null;
  const scoped = members ? { ...loaded.graph, nodes: loaded.graph.nodes.filter((n) => members.has(n.id)) } : loaded.graph;
  const result = evaluateRules(scoped, loaded.inventory, file, { set: option.set });
  return { ...loaded, graph: withRuleFindings(loaded.graph, result), rules: result };
}

/**
 * Apply the user's rules to what `load` returned. With no rule file it returns its input.
 * The findings are added to the graph that the command goes on to use.
 * @returns the same object with `graph` replaced and `rules` set to the evaluation result
 */
export function applyUserRules(ctx, loaded, values, { quiet = false } = {}) {
  if (values['rule-set'] && !values.rules && !rulesOption(values)) ctx.fail('--rule-set needs a rule file: add --rules <file>.');
  const option = rulesOption(values);
  if (!option) return loaded;
  try {
    const out = graphWithUserRules(loaded, option);
    if (!quiet) process.stderr.write(`${rulesSummary(out.rules)}\n`);
    return out;
  } catch (err) {
    // Exit code 2: a file that was given cannot be used. `run` reads this code from its steps (SA_RULES_INVALID).
    if (err instanceof RulesError) return ctx.fail(err.message, 2);
    throw err;
  }
}
