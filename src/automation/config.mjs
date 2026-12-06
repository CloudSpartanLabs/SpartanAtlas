// Local configuration for unattended runs: spartanatlas.config.json.
//
// The file says where output goes, which reports and exports to write, where
// snapshots are kept and for how long, and names "profiles": a selection plus what
// to produce for it. It never holds a credential. A key or a value that looks like
// one is refused with its path (never its value), because a configuration file is
// copied, committed and attached to tickets far more freely than a secret store.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isSecretName, redact } from '../report/facts.mjs';
import { AutomationError } from './log.mjs';
import { insideDir } from '../util/local-config.mjs';
import { MAX_JOBS } from '../render/pool.mjs';
import { defaultProfile } from '../providers/registry.mjs';
import { PROFILE_NAMES as DOCUMENT_PROFILES, SECTION_IDS, DETAIL_LEVELS } from '../report/sections.mjs';

// A selection names an account and a group. The file is read before any inventory, so
// the key names are those of the default provider; the neutral names "account" and
// "group" are accepted as well and mean the same.
const PROVIDER = defaultProfile();
/** The keys of a resolved selection that hold the account and the group. */
export const SELECTION_NAMES = Object.freeze({ account: PROVIDER.keys.account, group: PROVIDER.keys.group });
const SELECTION_TEXT_KEYS = [...new Set([SELECTION_NAMES.account, SELECTION_NAMES.group, 'account', 'group', 'resource'])];

export const CONFIG_SCHEMA = 'spartanatlas.config/v1';
export const CONFIG_FILE = 'spartanatlas.config.json';

/** Report types `spartanatlas report --type` accepts, as known when this was written. */
export const KNOWN_REPORTS = ['details', 'summary', 'governance', 'audit', 'network', 'cost'];
/** Export formats `spartanatlas export --format` accepts, as known when this was written. */
export const KNOWN_EXPORTS = ['xlsx', 'csv', 'drawio', 'vsdx', 'docx', 'svg', 'png', 'json'];
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const DEFAULTS = Object.freeze({
  output: join('out', 'runs'),
  diagrams: true,
  classic: true,
  reports: ['all'],
  exports: ['all'],
  pdf: false,
});

const TOP_KEYS = ['$schema', 'schema', 'output', 'snapshots', 'diagrams', 'classic', 'jobs', 'reports', 'exports', 'pdf', 'branding', 'rules', 'retention', 'profiles', 'documents'];
const PROFILE_KEYS = ['description', 'selection', 'diagrams', 'classic', 'jobs', 'reports', 'exports', 'pdf', 'output', 'discovery', 'documents'];
const DOCUMENT_KEYS = ['profile', 'sections', 'exclude', 'formats', 'template', 'detail', 'selection', 'name'];
/** Formats `spartanatlas document --format` accepts. */
export const KNOWN_DOCUMENT_FORMATS = ['html', 'pdf', 'docx', 'md'];
export const DOCUMENTS_MAX = 24;
const SELECTION_KEYS = [...SELECTION_TEXT_KEYS, 'tags'];
const BRANDING_KEYS = ['organisation', 'organization', 'logo', 'accent', 'classification'];
const RETENTION_KEYS = ['runs', 'snapshots', 'days'];
const SNAPSHOT_KEYS = ['store'];

// Names that hold credentials in other tools' configuration and are not caught by the
// report filter, which is tuned for Azure property names.
const CREDENTIAL_WORD = /(^|_)(pass|pwd|key|keys|sas|pat|pin|otp|auth|bearer|cert|certificate|pfx|pem)$|secret|password|passphrase|token|credential|apikey|privatekey|connectionstring/;
// camelCase, kebab-case and dotted names as words joined by "_": sshKey -> ssh_key.
const words = (key) => String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_');
/** Does this setting name look like it holds a credential? */
export const looksLikeCredentialKey = (key) => isSecretName(key) || CREDENTIAL_WORD.test(words(key));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pathOf = (path) => path.reduce((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s ? `${s}.${p}` : String(p)), '') || '(top level)';
const hasControl = (s) => /[\u0000-\u001f\u007f]/.test(s);

/**
 * Check a parsed configuration.
 * @returns {{ problems: { code, path, message }[], warnings: { path, message }[] }}
 *   problems with code SA_CONFIG_SECRET come first: they are the ones that must not be ignored.
 */
export function validateConfig(config) {
  const problems = [];
  const warnings = [];
  const bad = (path, message, code = 'SA_CONFIG_INVALID') => problems.push({ code, path: pathOf(path), message });
  if (!isObject(config)) {
    bad([], 'The configuration must be a JSON object.');
    return { problems, warnings };
  }

  // 1. Credentials, anywhere in the file, whatever the key is called and wherever it sits.
  const secretKeys = new Set();
  const visit = (v, path) => {
    if (Array.isArray(v)) return v.forEach((x, i) => visit(x, [...path, i]));
    if (!isObject(v)) return;
    for (const [k, x] of Object.entries(v)) {
      // Profile names are the user's own labels, not setting names.
      const isProfileName = path.length === 1 && path[0] === 'profiles';
      if (!isProfileName && looksLikeCredentialKey(k)) {
        secretKeys.add(pathOf([...path, k]));
        bad([...path, k], `"${k}" looks like a credential. Credentials never belong in ${CONFIG_FILE}: sign in with npm run signin, or give a service principal its certificate or secret through your scheduler's own secret store (${PROVIDER.cli.discovery.doc}).`, 'SA_CONFIG_SECRET');
        continue;
      }
      visit(x, [...path, k]);
    }
  };
  visit(config, []);
  let valueHits = [];
  try { valueHits = redact(config).secrets; } catch { /* unreadable shapes are reported below */ }
  for (const p of valueHits) {
    if ([...secretKeys].some((k) => p === k || p.startsWith(`${k}.`) || p.startsWith(`${k}[`))) continue;
    problems.push({ code: 'SA_CONFIG_SECRET', path: p, message: `The value of "${p}" looks like a secret (a key, a token or a sign-in inside an address). It is not shown here. Remove it: credentials never belong in ${CONFIG_FILE}.` });
  }

  // 2. Shape.
  const unknown = (obj, allowed, path) => {
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k) && !secretKeys.has(pathOf([...path, k]))) bad([...path, k], `Unknown setting "${k}". Known here: ${allowed.filter((a) => a !== '$schema').join(', ')}.`);
    }
  };
  const text = (v, path, { optional = true } = {}) => {
    if (v === undefined && optional) return;
    if (typeof v !== 'string' || v.trim() === '') return bad(path, 'Must be a non-empty text value.');
    if (hasControl(v)) bad(path, 'Must not contain control characters.');
    if (v.length > 1024) bad(path, 'Is longer than 1024 characters.');
  };
  const flag = (v, path) => { if (v !== undefined && typeof v !== 'boolean') bad(path, 'Must be true or false.'); };
  const list = (v, path, known, what) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) return bad(path, `Must be a list, for example ["${known[0]}"]. Use [] for none.`);
    v.forEach((x, i) => {
      if (typeof x !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(x)) return bad([...path, i], `Must be the name of ${what} in lower case, for example "${known[0]}".`);
      if (x !== 'all' && !known.includes(x)) warnings.push({ path: pathOf([...path, i]), message: `"${x}" is not ${what} this version knows (${known.join(', ')}, all). It is passed on as written; the step fails if the command does not accept it.` });
    });
    if (v.includes('all') && v.length > 1) warnings.push({ path: pathOf(path), message: '"all" already includes the others.' });
  };
  const count = (v, path) => { if (v !== undefined && !(Number.isInteger(v) && v >= 1 && v <= 100000)) bad(path, 'Must be a whole number, 1 or more.'); };
  const produced = (obj, path) => {
    flag(obj.diagrams, [...path, 'diagrams']);
    flag(obj.classic, [...path, 'classic']);
    if (obj.jobs !== undefined && !(Number.isInteger(obj.jobs) && obj.jobs >= 1 && obj.jobs <= MAX_JOBS)) bad([...path, 'jobs'], `Must be a whole number from 1 to ${MAX_JOBS}: how many diagrams to lay out at once.`);
    flag(obj.pdf, [...path, 'pdf']);
    list(obj.reports, [...path, 'reports'], KNOWN_REPORTS, 'a report type');
    list(obj.exports, [...path, 'exports'], KNOWN_EXPORTS, 'an export format');
    text(obj.output, [...path, 'output']);
    documents(obj.documents, [...path, 'documents']);
  };
  const selectionShape = (sel, at) => {
    if (!isObject(sel)) return bad(at, `Must be an object, for example { "${SELECTION_NAMES.group}": "rg-prod-web" }.`);
    unknown(sel, SELECTION_KEYS, at);
    for (const k of SELECTION_TEXT_KEYS) text(sel[k], [...at, k]);
    if (sel.tags !== undefined) {
      if (!Array.isArray(sel.tags)) bad([...at, 'tags'], 'Must be a list of name=value, for example ["env=prod"].');
      else sel.tags.forEach((t, i) => { text(t, [...at, 'tags', i], { optional: false }); });
    }
  };
  // Documents (docs/documentation.md). Checked strictly: a name that is not known is an error here, not at three in the morning.
  const oneOf = (v, path, known, what) => {
    if (!Array.isArray(v)) return bad(path, `Must be a list of ${what}, for example ["${known[0]}"].`);
    v.forEach((x, i) => { if (typeof x !== 'string' || !known.includes(x)) bad([...path, i], `Is not ${what === 'formats' ? 'a format' : 'a section'}. Known: ${known.join(', ')}.`); });
    if (new Set(v).size !== v.length) bad(path, 'Names the same value more than once.');
  };
  function documents(v, path) {
    if (v === undefined) return;
    if (!Array.isArray(v)) return bad(path, 'Must be a list of documents, for example [{ "profile": "executive", "formats": ["html", "docx"] }]. Use [] for none.');
    if (v.length > DOCUMENTS_MAX) bad(path, `Lists more than ${DOCUMENTS_MAX} documents.`);
    const names = new Set();
    v.slice(0, DOCUMENTS_MAX).forEach((d, i) => {
      const at = [...path, i];
      if (!isObject(d)) return bad(at, 'Must be an object, for example { "profile": "executive", "formats": ["html"] }.');
      unknown(d, DOCUMENT_KEYS, at);
      if (d.profile === undefined && d.template === undefined) bad([...at, 'profile'], `Is required unless "template" names a file that sets it. One of: ${DOCUMENT_PROFILES.join(', ')}.`);
      if (d.profile !== undefined && (typeof d.profile !== 'string' || !DOCUMENT_PROFILES.includes(d.profile))) bad([...at, 'profile'], `Must be one of: ${DOCUMENT_PROFILES.join(', ')}.`);
      if (d.formats === undefined) bad([...at, 'formats'], `Is required: a list of ${KNOWN_DOCUMENT_FORMATS.join(', ')}.`);
      else { oneOf(d.formats, [...at, 'formats'], KNOWN_DOCUMENT_FORMATS, 'formats'); if (Array.isArray(d.formats) && !d.formats.length) bad([...at, 'formats'], 'Names no format. Remove the document instead.'); }
      if (d.sections !== undefined) { oneOf(d.sections, [...at, 'sections'], SECTION_IDS, 'sections'); if (Array.isArray(d.sections) && !d.sections.length) bad([...at, 'sections'], 'Names no section. Leave it out to use the sections of the profile.'); }
      if (d.exclude !== undefined) oneOf(d.exclude, [...at, 'exclude'], SECTION_IDS, 'sections');
      if (d.detail !== undefined && (typeof d.detail !== 'string' || !DETAIL_LEVELS.includes(d.detail))) bad([...at, 'detail'], `Must be one of: ${DETAIL_LEVELS.join(', ')}.`);
      text(d.template, [...at, 'template']);
      if (typeof d.template === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(d.template)) bad([...at, 'template'], 'Must be the path of a file on this computer, not an address: nothing is fetched from a network.');
      if (d.selection !== undefined) selectionShape(d.selection, [...at, 'selection']);
      if (d.name !== undefined && (typeof d.name !== 'string' || !PROFILE_NAME.test(d.name))) bad([...at, 'name'], 'Has letters, digits, "-" and "_" only, starts with a letter or digit and is at most 64 characters: it becomes the name of a folder.');
      const name = documentName(d, i);
      if (names.has(name.toLowerCase())) bad([...at, 'name'], `Two documents would be written to the same folder ("${name}"). Give each its own "name".`);
      names.add(name.toLowerCase());
    });
  }

  unknown(config, TOP_KEYS, []);
  if (config.schema === undefined) bad(['schema'], `Missing. Add "schema": "${CONFIG_SCHEMA}".`);
  else if (config.schema !== CONFIG_SCHEMA) bad(['schema'], `Is "${String(config.schema).slice(0, 80)}". This version reads "${CONFIG_SCHEMA}".`);
  if (config.$schema !== undefined) text(config.$schema, ['$schema']);
  produced(config, []);

  if (config.snapshots !== undefined) {
    if (!isObject(config.snapshots)) bad(['snapshots'], 'Must be an object, for example { "store": "snapshots" }.');
    else { unknown(config.snapshots, SNAPSHOT_KEYS, ['snapshots']); text(config.snapshots.store, ['snapshots', 'store'], { optional: false }); }
  }
  if (config.rules !== undefined) {
    // Your own rules (docs/documentation.md): { "file": "rules.json", "set": "baseline" }.
    if (!isObject(config.rules)) bad(['rules'], 'Must be an object, for example { "file": "rules.json" }.');
    else {
      unknown(config.rules, ['file', 'set'], ['rules']);
      text(config.rules.file, ['rules', 'file']);
      text(config.rules.set, ['rules', 'set']);
      if (config.rules.file === undefined) bad(['rules', 'file'], 'Is required: the path of a rule file on this computer.');
      if (typeof config.rules.file === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(config.rules.file)) bad(['rules', 'file'], 'Must be the path of a file on this computer, not an address: nothing is fetched from a network.');
    }
  }
  if (config.branding !== undefined) {
    if (!isObject(config.branding)) bad(['branding'], 'Must be an object, for example { "organisation": "Contoso" }.');
    else {
      unknown(config.branding, BRANDING_KEYS, ['branding']);
      text(config.branding.organisation, ['branding', 'organisation']);
      text(config.branding.organization, ['branding', 'organization']);
      if (config.branding.organisation !== undefined && config.branding.organization !== undefined) bad(['branding', 'organization'], 'Give the name once: "organisation" or "organization", not both.');
      text(config.branding.logo, ['branding', 'logo']);
      text(config.branding.classification, ['branding', 'classification']);
      if (config.branding.accent !== undefined && (typeof config.branding.accent !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(config.branding.accent))) bad(['branding', 'accent'], 'Must be a colour as #rrggbb, for example "#0b6e4f".');
      if (typeof config.branding.logo === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(config.branding.logo)) bad(['branding', 'logo'], 'Must be the path of a file on this computer, not an address: nothing is fetched from a network.');
    }
  }
  if (config.retention !== undefined) {
    if (!isObject(config.retention)) bad(['retention'], 'Must be an object, for example { "runs": 12, "snapshots": 52 }.');
    else { unknown(config.retention, RETENTION_KEYS, ['retention']); for (const k of RETENTION_KEYS) count(config.retention[k], ['retention', k]); }
  }
  if (config.profiles !== undefined) {
    if (!isObject(config.profiles)) bad(['profiles'], 'Must be an object of named profiles.');
    else {
      for (const [name, profile] of Object.entries(config.profiles)) {
        const at = ['profiles', name];
        if (!PROFILE_NAME.test(name)) bad(at, 'A profile name has letters, digits, "-" and "_" only, starts with a letter or digit and is at most 64 characters: it becomes part of folder names and of the printed schedule.');
        if (!isObject(profile)) { bad(at, 'Must be an object.'); continue; }
        unknown(profile, PROFILE_KEYS, at);
        text(profile.description, [...at, 'description']);
        text(profile.discovery, [...at, 'discovery']);
        produced(profile, at);
        if (profile.selection !== undefined) {
          const sel = profile.selection;
          if (!isObject(sel)) { bad([...at, 'selection'], `Must be an object, for example { "${SELECTION_NAMES.group}": "rg-prod-web" }.`); continue; }
          unknown(sel, SELECTION_KEYS, [...at, 'selection']);
          for (const k of SELECTION_TEXT_KEYS) text(sel[k], [...at, 'selection', k]);
          if (sel.tags !== undefined) {
            if (!Array.isArray(sel.tags)) bad([...at, 'selection', 'tags'], 'Must be a list of name=value, for example ["env=prod"].');
            else sel.tags.forEach((t, i) => { text(t, [...at, 'selection', 'tags', i], { optional: false }); });
          }
        }
      }
    }
  }
  problems.sort((a, b) => Number(b.code === 'SA_CONFIG_SECRET') - Number(a.code === 'SA_CONFIG_SECRET'));
  return { problems, warnings };
}

/** The configuration file to use: the one given, or spartanatlas.config.json in `cwd`. Null when there is none. */
export function findConfig({ path = null, cwd = process.cwd() } = {}) {
  if (path) {
    const abs = resolve(cwd, path);
    if (!existsSync(abs)) throw new AutomationError('SA_CONFIG_NOT_FOUND', `Configuration not found: ${path}`, { exitCode: 2 });
    return abs;
  }
  const local = join(cwd, CONFIG_FILE);
  return existsSync(local) ? local : null;
}

/**
 * Read and check the configuration.
 * @returns {{ path: string|null, baseDir: string, config: object, warnings: object[] }}
 *   With no file: the defaults, with paths relative to `cwd`.
 * @throws AutomationError SA_CONFIG_NOT_FOUND, SA_CONFIG_INVALID or SA_CONFIG_SECRET (exit code 2)
 */
export function loadConfig({ path = null, cwd = process.cwd() } = {}) {
  const file = findConfig({ path, cwd });
  if (!file) return { path: null, baseDir: cwd, config: { schema: CONFIG_SCHEMA }, warnings: [] };
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
  } catch (err) {
    // A JSON error quotes the text near the mistake, which could be a pasted secret: only the position is kept.
    const where = /position (\d+)/.exec(err.message)?.[1];
    throw new AutomationError('SA_CONFIG_INVALID', `${path ?? CONFIG_FILE} ${err.code ? `cannot be read (${err.code})` : `is not valid JSON${where ? ` (near character ${where})` : ''}`}.`, { exitCode: 2 });
  }
  const { problems, warnings } = validateConfig(config);
  if (problems.length) {
    const code = problems.some((p) => p.code === 'SA_CONFIG_SECRET') ? 'SA_CONFIG_SECRET' : 'SA_CONFIG_INVALID';
    const err = new AutomationError(code, `${path ?? CONFIG_FILE} cannot be used:\n${problems.map((p) => `  - ${p.path}: ${p.message}`).join('\n')}`, { exitCode: 2 });
    err.problems = problems;
    throw err;
  }
  return { path: file, baseDir: dirname(file), config, warnings };
}

const uniq = (list) => [...new Set(list)];

/** The folder name of one configured document: its name, else its profile, else its place in the list. */
export function documentName(d, i) {
  if (typeof d?.name === 'string' && PROFILE_NAME.test(d.name)) return d.name;
  if (typeof d?.profile === 'string' && PROFILE_NAME.test(d.profile)) return d.profile;
  return `document-${i + 1}`;
}

/**
 * The settings one run uses: the top level of the configuration, overridden by the
 * named profile. Paths in the file are relative to the folder the file is in.
 * @returns {{ profile, description, output, store, diagrams, reports, exports, pdf, selection, discovery, branding, rules, documents, retention }}
 * @throws AutomationError SA_PROFILE_UNKNOWN (exit code 2)
 */
export function resolveSettings({ config, baseDir }, profileName = null) {
  let profile = {};
  if (profileName !== null && profileName !== undefined) {
    const names = Object.keys(config.profiles ?? {});
    if (!PROFILE_NAME.test(String(profileName)) || !Object.hasOwn(config.profiles ?? {}, profileName)) {
      throw new AutomationError('SA_PROFILE_UNKNOWN', `No profile named "${String(profileName).slice(0, 64)}" in the configuration. ${names.length ? `Profiles: ${names.join(', ')}.` : 'It defines no profiles.'}`, { exitCode: 2 });
    }
    profile = config.profiles[profileName];
  }
  const pick = (key) => profile[key] ?? config[key] ?? DEFAULTS[key];
  const abs = (p) => (p === undefined || p === null ? null : (isAbsolute(p) ? p : resolve(baseDir, p)));
  const sel = profile.selection ?? {};
  const branding = config.branding ? {
    organisation: config.branding.organisation ?? config.branding.organization ?? null,
    logo: abs(config.branding.logo),
  } : null;
  return {
    profile: profileName ?? null,
    description: profile.description ?? null,
    output: abs(pick('output')),
    store: abs(config.snapshots?.store),
    diagrams: pick('diagrams'),
    // false: the diagrams step leaves out the architecture diagrams (render --no-classic) and writes the atlas diagrams, details and explorer.
    classic: pick('classic'),
    jobs: profile.jobs ?? config.jobs ?? null,
    reports: uniq(pick('reports')),
    exports: uniq(pick('exports')),
    pdf: pick('pdf'),
    selection: {
      [SELECTION_NAMES.account]: sel[SELECTION_NAMES.account] ?? sel.account ?? null,
      [SELECTION_NAMES.group]: sel[SELECTION_NAMES.group] ?? sel.group ?? null,
      resource: sel.resource ?? null,
      tags: sel.tags ?? [],
    },
    discovery: abs(profile.discovery),
    branding,
    rules: config.rules?.file ? { file: abs(config.rules.file), set: config.rules.set ?? null } : null,
    documents: (profile.documents ?? config.documents ?? []).map((d, i) => ({
      name: documentName(d, i), profile: d.profile ?? null, sections: d.sections ?? null, exclude: d.exclude ?? [], formats: uniq(d.formats),
      template: abs(d.template), detail: d.detail ?? null,
      selection: d.selection ? {
        [SELECTION_NAMES.account]: d.selection[SELECTION_NAMES.account] ?? d.selection.account ?? null,
        [SELECTION_NAMES.group]: d.selection[SELECTION_NAMES.group] ?? d.selection.group ?? null,
        resource: d.selection.resource ?? null, tags: d.selection.tags ?? [],
      } : null,
    })),
    retention: { runs: config.retention?.runs ?? null, snapshots: config.retention?.snapshots ?? null, days: config.retention?.days ?? null },
  };
}

/**
 * The path settings of one run that point outside `baseDir`, by their name in the file.
 * Asked for a configuration that was picked up from the current folder without being named (see outsideFolderText).
 */
export function pathsOutside(settings, baseDir) {
  const named = [
    ['output', settings.output], ['snapshots.store', settings.store], ['branding.logo', settings.branding?.logo], ['rules.file', settings.rules?.file],
    ['discovery', settings.discovery], ...settings.documents.map((d) => [`documents (${d.name}).template`, d.template]),
  ];
  return named.filter(([, path]) => typeof path === 'string' && path && !insideDir(baseDir, path)).map(([name]) => name);
}

/** A starting configuration, with fictional names. Written by `spartanatlas config init`. */
export function sampleConfig() {
  return {
    schema: CONFIG_SCHEMA,
    output: 'out/runs',
    snapshots: { store: 'snapshots' },
    diagrams: true,
    reports: ['summary', 'governance', 'network'],
    exports: ['xlsx', 'csv'],
    pdf: false,
    // No logo: a path here is relative to this file, and a starting file must not name one that may not exist beside it.
    branding: { organisation: 'Contoso Outfitters' },
    retention: { runs: 12, snapshots: 52 },
    profiles: {
      weekly: {
        description: 'Everything in the inventory, once a week.',
        reports: ['all'],
        exports: ['all'],
      },
      'prod-web': {
        description: `One ${PROVIDER.terms.group}, for the team that owns it.`,
        selection: { [SELECTION_NAMES.group]: 'rg-prod-web', tags: ['env=prod'] },
        diagrams: false,
        reports: ['summary', 'details'],
        exports: ['xlsx'],
      },
    },
  };
}
