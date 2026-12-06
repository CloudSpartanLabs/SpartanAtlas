// How a role assignment's principal is shown in the reports.
//
// Discovery can read directory display names (-PrincipalNames). A name is personal
// data: it is shown as it was read and nothing else about the person is. Without a
// name the principal is shown by its directory object ID, exactly as before names
// existed. Comparisons (src/analysis/diff.mjs) key on the ID, never on the name.

import { esc } from './shell.mjs';
import { defaultProfile, sectionKey } from '../providers/registry.mjs';

/** The display name carried by a graph permission, or null. */
export function principalName(p) {
  const name = p?.principal?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/** For a table with its own type column: the name with the ID in smaller text, or the ID alone. */
export function principalCell(p) {
  const name = principalName(p);
  const id = `<code>${esc(p?.principal?.id ?? '')}</code>`;
  return name ? `${esc(name)}<div class="muted small">${id}</div>` : id;
}

/** "Name (type)" with the ID in smaller text, or "type ID" when there is no name. */
export function principalWithType(p) {
  const name = principalName(p);
  const type = esc(p?.principal?.type ?? '');
  const id = `<code>${esc(p?.principal?.id ?? '')}</code>`;
  return name ? `${esc(name)} (${type})<div class="muted small">${id}</div>` : `${type} ${id}`;
}

/** Plain text for exports and terminal output: "Name (type)", or "" without a name. */
export function principalText(p) {
  const name = principalName(p);
  return name ? `${name} (${p?.principal?.type ?? 'Unknown'})` : '';
}

/** One sentence saying why names or IDs are shown. `sections` is graph.discovery.sections. */
export function principalNamesNote(sections = {}, profile = defaultProfile()) {
  const s = sections[sectionKey(profile, 'principals')];
  if (s && ['ok', 'empty'].includes(s.status)) {
    return profile.text.directoryNamesRead;
  }
  if (s && ['denied', 'error', 'unavailable'].includes(s.status)) {
    return `Users, groups and applications are shown by their directory object ID because principal names could not be read${s.message ? `: ${esc(s.message)}` : '.'}`;
  }
  // Not requested (or an inventory written before names could be read).
  return profile.text.directoryNamesNotRead;
}
