// How a file or folder is named in what a command prints.
import { resolve, relative, isAbsolute, basename, sep } from 'node:path';

/**
 * A path under the current folder is shown relative to it. Anything else is shown in
 * full: "../../../../home/..." is harder to read, and to paste, than the absolute path.
 */
export function shownPath(path, cwd = process.cwd()) {
  const abs = resolve(cwd, path);
  const rel = relative(cwd, abs);
  if (rel === '') return basename(abs);
  return (rel.startsWith('..') || isAbsolute(rel) ? abs : rel).split(sep).join('/');
}
