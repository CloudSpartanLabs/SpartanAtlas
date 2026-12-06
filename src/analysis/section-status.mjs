// How the status of one part of discovery is worded, everywhere it is shown.
//
// A part that failed (denied, error, unavailable) but still carries a count was read
// in part: discovery kept what it had (docs/inventory-format.md). It is "Partly read:
// n records", never "Not read", and the sentence about what is missing without the
// part does not apply to it, because rows of it are shown.

export const FAILED_STATUSES = ['denied', 'error', 'unavailable'];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** True when a part failed but holds records: partly read. */
export function sectionPartial(section) {
  return Boolean(section) && FAILED_STATUSES.includes(section.status) && Number.isFinite(section.count) && section.count > 0;
}

/** "Partly read: 3 records" */
export function partlyReadText(section) {
  return `Partly read: ${plural(section.count, 'record')}`;
}

/**
 * IDs of the accounts a part says it could not read, as the provider profile reads
 * them from the part's own record. Empty when it names none.
 */
export function sectionUnreadAccounts(section, profile) {
  if (!section || typeof section !== 'object') return [];
  try { return profile.inventory.unreadAccounts({ resources: section }, {}); } catch { return []; }
}

/** "Not read for subscription a, b." unless the message already names every one of them. Empty when there is none. */
export function unreadAccountsText(section, profile) {
  const ids = sectionUnreadAccounts(section, profile);
  const message = String(section?.message ?? '').toLowerCase();
  const missing = ids.filter((id) => !message.includes(String(id).toLowerCase()));
  if (!missing.length) return '';
  return `Not read for ${missing.length === 1 ? profile.terms.account : profile.terms.accounts} ${missing.join(', ')}.`;
}

/** Join sentences: each ends with exactly one full stop, and none is said twice. */
export function joinSentences(parts) {
  const seen = new Set();
  const out = [];
  for (const raw of parts) {
    const text = String(raw ?? '').trim().replace(/[.\s]+$/, '');
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(/[!?:]$/.test(text) ? text : `${text}.`);
  }
  return out.join(' ');
}

const READ_STATUSES = ['ok', 'empty'];

/**
 * How well the parts a number depends on were read:
 *   'read'           every part was read
 *   'partial'        a part failed, and another was read or it still holds records
 *   'failed'         a part failed and nothing of them was read
 *   'some-requested' no part failed, some were read and some were not requested
 *   'not-requested'  none was requested
 */
export function readState(sections = {}, keys = []) {
  const list = keys.map((k) => sections?.[k] ?? null);
  const read = list.filter((s) => s && READ_STATUSES.includes(s.status)).length;
  const failed = list.filter((s) => s && FAILED_STATUSES.includes(s.status));
  if (keys.length && read === keys.length) return 'read';
  if (failed.length) return read > 0 || failed.some(sectionPartial) ? 'partial' : 'failed';
  return read > 0 ? 'some-requested' : 'not-requested';
}

/**
 * A count for a tile or a heading that never shows a part that was not read as 0:
 * the number, "Not read", "Not requested", or "n (partly read)".
 */
export function countOrState(count, state) {
  if (state === 'partial') return `${count} (partly read)`;
  if (state === 'failed') return count > 0 ? `${count} (partly read)` : 'Not read';
  if (state === 'not-requested') return count > 0 ? count : 'Not requested';
  return count;
}

/** The keys among `keys` whose part failed. */
export function failedKeys(sections = {}, keys = []) {
  return keys.filter((k) => sections?.[k] && FAILED_STATUSES.includes(sections[k].status));
}

/** "a", "a and b", "a, b and c" */
export function listText(items) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
