// `spartanatlas access <inventory> [resource|group|account] [--json]`
//
// With a target: the role assignments on it and at each scope above it, the policy
// assignments and exemptions that reach it, and the locks on or above it.
// Without one: the access matrix (principal, scope, role).
//
// Wording: assignments are "assigned at or above this scope". Nothing here says a
// principal has access: deny rules, conditions, group membership and time-limited
// activation are not read, so the effective result is not known.

import { profileOf, kindLabel } from '../providers/registry.mjs';
import { refuseSelection } from './commands.mjs';
import { listsNoResources, noResourcesLine } from './empty-inventory.mjs';
import { accessMatrix, governanceAt, partState, partStateNote, permissionsRead, resolveScope, roleNotes, ACCESS_CAVEAT, EXEMPTION_STATUS_TEXT } from '../analysis/access.mjs';

const print = (lines) => process.stdout.write((Array.isArray(lines) ? lines.join('\n') : lines) + '\n');
// Terminal output: control characters in a name must not reach the terminal.
const plain = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
const who = (p) => (p.name ? `${plain(p.name)} (${plain(p.type)}, ${plain(p.id)})` : `${plain(p.type)} ${plain(p.id)}`);

export function access(ctx, [inventoryPath, ...targetWords], values) {
  if (!inventoryPath) ctx.fail('access needs an inventory file.');
  refuseSelection(ctx, values, 'access', 'Name the resource, group or account after the inventory file: access <inventory> <name or ID>.');
  const graph = ctx.loadGraph(inventoryPath);
  // An inventory without resources still answers (./empty-inventory.mjs): role assignments at the scopes above may have been read.
  if (listsNoResources(graph)) (values.json ? process.stderr : process.stdout).write(`${values.json ? 'spartanatlas: ' : ''}${noResourcesLine(graph)}\n`);
  const profile = profileOf(graph);
  const g = profile.governance;
  const kind = (k) => kindLabel(profile, k, { lowerCase: true });
  // What to say when a part is missing or partial: the part's own message when it failed, the switch only when it was not asked for.
  const permOption = profile.sections.find((s) => s.role === 'permissions')?.option;
  const permState = partState(graph, 'permissions', graph.permissions);
  const roleNote = (read) => partStateNote(permState, { read, what: 'Role assignments', hint: permOption ? `run discovery with ${permOption}` : '' });
  const detailHint = g.detailOption ? `run discovery with ${g.detailOption}` : '';
  const notRead = roleNote(false);
  const text = targetWords.join(' ').trim();

  if (!text) {
    const rows = accessMatrix(graph, { scopeOrder: profile.permissions.scopeOrder });
    if (values.json) return print(JSON.stringify({ read: permissionsRead(graph), state: permState, caveat: ACCESS_CAVEAT, rows }, null, 2));
    if (!permissionsRead(graph)) return print(notRead);
    return print([
      ...rows.map((r) => {
        const notes = r.roleRead ? roleNotes(r) : [];
        return `${who({ name: r.principalName, type: r.principalType, id: r.principalId })}\n    ${plain(r.role)}${notes.length ? ` [${notes.join(', ')}]` : ''} assigned at ${kind(r.scopeKind)} ${plain(r.scopeName ?? r.scopeNativeId ?? r.scopeId)}`;
      }),
      '',
      ...(roleNote(true) ? [roleNote(true)] : []),
      `${rows.length} role assignment(s). Assigned, not effective: ${g.accessNotRead}`,
    ]);
  }

  const { target, problems } = resolveScope(graph, text);
  if (problems) ctx.fail(problems.join('\n'), 3);
  const x = governanceAt(graph, target);
  if (values.json) return print(JSON.stringify(x, null, 2));

  const from = (o) => (o.relation === 'direct' ? 'on this scope' : `inherited from ${plain(o.inheritedFrom)}`);
  const lines = [`${kind(target.kind)} ${plain(target.name)}`, `  ${x.chain.map((c) => `${kind(c.kind)} ${plain(c.name ?? c.id)}`).join('  <  ')}`, ''];

  lines.push('Role assignments, assigned at or above this scope:');
  if (!x.access.read) lines.push(`  ${notRead}`);
  else if (!x.access.total) lines.push(roleNote(true) ? `  ${roleNote(true)}` : '  None was returned.');
  else {
    if (roleNote(true)) lines.push(`  ${roleNote(true)}`);
    for (const l of x.access.levels) {
      for (const a of l.assignments) {
        const notes = a.roleDefinition ? roleNotes(a.roleDefinition) : [];
        lines.push(`  ${plain(a.role)}${notes.length ? ` [${notes.join(', ')}]` : ''}  ${who(a.principal)}\n      ${kind(l.scope.kind)} ${plain(l.scope.name ?? l.scope.id)}, ${from({ relation: l.relation, inheritedFrom: l.inheritedFrom })}`);
      }
    }
  }
  lines.push('', 'Policy assignments on or above this scope:');
  const policyNote = partStateNote(x.policy.state.assignments, { read: x.policy.read.assignments, what: 'Policy assignments', hint: detailHint });
  if (!x.policy.read.assignments) lines.push(`  ${policyNote}`);
  else if (!x.policy.assignments.length) lines.push(policyNote ? `  ${policyNote}` : '  None was returned.');
  else for (const a of x.policy.assignments) lines.push(`  ${plain(a.displayName ?? a.name)}  ${kind(a.scope.kind)} ${plain(a.scope.name ?? a.scope.id)}, ${from(a)}${a.excluded ? '; this scope is excluded from it' : a.enforced === false ? `; ${g.notEnforced.toLowerCase()}` : ''}`);
  if (x.policy.nonCompliant.length) lines.push(`  ${x.policy.nonCompliant.length} non-compliant state(s) reported for this resource: ${x.policy.nonCompliant.map((f) => plain(f.title)).join('; ')}`);
  if (x.policy.read.exemptions) {
    lines.push('', 'Policy exemptions on or above this scope (state measured from the inventory\'s retrieval time):');
    const exemptionNote = partStateNote(x.policy.state.exemptions, { read: true, what: 'Policy exemptions' });
    if (exemptionNote) lines.push(`  ${exemptionNote}`);
    else if (!x.policy.exemptions.length) lines.push('  None was returned.');
    for (const e of x.policy.exemptions) lines.push(`  ${plain(e.displayName ?? e.name)}  ${from(e)}; ${e.expiresOn ? `ends ${String(e.expiresOn).slice(0, 10)}; ` : ''}${EXEMPTION_STATUS_TEXT[e.status].toLowerCase()}`);
  }
  lines.push('', 'Locks on or above this scope:');
  const lockNote = partStateNote(x.locks.state, { read: x.locks.read, what: 'Locks', none: 'no lock', hint: detailHint });
  if (!x.locks.read) lines.push(`  ${lockNote}`);
  else if (!x.locks.locks.length) lines.push(lockNote ? `  ${lockNote}` : '  None was returned. A resource without a lock is not a finding by itself.');
  else for (const l of x.locks.locks) lines.push(`  ${plain(l.name)}  ${g.lockLevels[l.prevents] ?? plain(l.level)}; ${from(l)}`);
  if (x.locks.read && x.locks.locks.length && lockNote) lines.push(`  ${lockNote}`);
  if (x.policy.read.assignments && x.policy.assignments.length && policyNote) lines.push('', `Policy assignments: ${policyNote}`);
  lines.push('', `Assigned, not effective: ${g.accessNotRead}`);
  print(lines);
}
