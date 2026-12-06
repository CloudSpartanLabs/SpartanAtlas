// The configuration file as the ordinary commands see it: only its `branding` and
// `rules` blocks, read from this computer.
//
// Which file: the one named with --config, else SPARTANATLAS_CONFIG (set by `run` for
// the commands it starts), else spartanatlas.config.json in the current folder. The
// last is "implicit": the command line did not ask for it, so the caller says on
// stderr that it was used. --no-config (SPARTANATLAS_NO_CONFIG for the commands `run`
// starts) reads none of them.
//
// Every path taken from the file is relative to the folder the file is in, and must
// be a regular file: not a folder, a device or a pipe, and not a link that leads
// nowhere or in a circle. `run`, `config` and `schedule` validate the whole file
// (src/automation/config.mjs); here a file that cannot be read only costs what it
// would have added, with a warning.

import { lstatSync, statSync, realpathSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve, dirname, relative } from 'node:path';

export const LOCAL_CONFIG_FILE = 'spartanatlas.config.json';
export const LOCAL_CONFIG_MAX_BYTES = 1024 * 1024;

/**
 * Why a path cannot be read as a regular file, or null when it can.
 * Nothing is opened: a device or a pipe is refused by what it is.
 * @returns {null | 'missing' | 'not-a-file' | 'too-large' | 'link-loop'}
 */
export function regularFileProblem(path, maxBytes = Infinity) {
  let stat;
  try {
    // A link is followed to what it names; a link in a circle, or to nothing, ends here.
    if (lstatSync(path).isSymbolicLink()) realpathSync(path);
    stat = statSync(path);
  } catch (err) {
    return err?.code === 'ELOOP' ? 'link-loop' : 'missing';
  }
  if (!stat.isFile()) return 'not-a-file';
  if (stat.size > maxBytes) return 'too-large';
  return null;
}

const PROBLEM_TEXT = { missing: 'was not found', 'not-a-file': 'is not a regular file', 'too-large': 'is too large', 'link-loop': 'is a link that leads in a circle' };
export const regularFileProblemText = (problem) => PROBLEM_TEXT[problem] ?? 'cannot be read';

/**
 * @param values  the command-line options (`config`, `no-config`)
 * @returns {null | { file, shown, implicit: boolean, baseDir, config: object|null, warning: string|null }}
 *   null when no file applies. `config` is null (with a warning) when the file could not be used.
 */
export function localConfig(values = {}, { cwd = process.cwd(), env = process.env } = {}) {
  if (values['no-config'] || env.SPARTANATLAS_NO_CONFIG) return null;
  const named = values.config ?? (env.SPARTANATLAS_CONFIG ? env.SPARTANATLAS_CONFIG : null);
  const file = named ? resolve(cwd, named) : join(cwd, LOCAL_CONFIG_FILE);
  const implicit = !named;
  const problem = regularFileProblem(file, LOCAL_CONFIG_MAX_BYTES);
  if (problem === 'missing' && implicit) return null;
  const shown = implicit ? `./${LOCAL_CONFIG_FILE}` : String(named);
  const out = { file, shown, implicit, baseDir: dirname(file), config: null, warning: null };
  if (problem) return { ...out, warning: `The configuration file ${shown} ${regularFileProblemText(problem)}, so its branding and rules are not applied.` };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    out.config = parsed;
  } catch {
    // The reason is not repeated: a JSON error quotes the text near the mistake.
    out.warning = `The configuration file ${shown} could not be read, so its branding and rules are not applied.`;
  }
  return out;
}

/** Is `path` the folder `dir` or something under it? Both are read as written: a link is not followed. */
export function insideDir(dir, path) {
  const rel = relative(resolve(dir), resolve(dir, path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * The rule for a configuration file that was found in the current folder and not named
 * on the command line: it may only name paths under its own folder. Somebody else can
 * leave such a file in a folder; it must not be able to send an inventory copy or the
 * reports elsewhere, or to pull in a file from elsewhere. A file named with --config
 * (or SPARTANATLAS_CONFIG) was asked for, and may name any path.
 */
export const outsideFolderText = (shown, setting) => `${shown} was found in the current folder and was not named on the command line, and its "${setting}" points outside that folder. A configuration that was not asked for may only name paths under its own folder. Name it with --config <file> to allow this path, or use --no-config.`;

/** A path written in the configuration file, as an absolute path: relative to the file, not to the current folder. */
export const fromConfigDir = (local, path) => (isAbsolute(path) ? path : resolve(local.baseDir, path));

/** Does the file hold something the ordinary commands use? */
export function localConfigUse(local) {
  const c = local?.config;
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  return [isObject(c?.branding) && Object.keys(c.branding).length ? 'branding' : null, isObject(c?.rules) && typeof c.rules.file === 'string' ? 'rules' : null].filter(Boolean);
}
