// One table for the command line: every option with its one-line description, and for
// every command the options it accepts, its arguments and an example. The option list
// handed to parseArgs, the help of each command and the check that refuses an option
// a command does not use are all made from it, so they cannot say different things.
import { cliAliases, defaultProfile } from '../providers/registry.mjs';

const PROFILE = defaultProfile();
const SAMPLE = PROFILE.cli.sampleInventory;
const ICONS = PROFILE.icons.option;

/** Every option: how parseArgs reads it, the value shown in help, and one line of description. */
export const OPTIONS = {
  // Where output goes, and what it is called
  out: { type: 'string', short: 'o', value: '<path>', text: 'Where to write: a file or a folder, as the usage line says. Folders are created.' },
  title: { type: 'string', value: '<text>', text: 'Title on the pages, instead of the one made from the scope.' },
  json: { type: 'boolean', text: 'Print JSON instead of text.' },
  'html-only': { type: 'boolean', text: 'Write the HTML and skip printing it to PDF (no browser needed).' },
  // Narrowing an inventory
  account: { type: 'string', value: '<id-or-name>', text: 'Keep one account.' },
  group: { type: 'string', value: '<name>', text: 'Keep one group. Add --account when two accounts have a group of that name.' },
  resource: { type: 'string', value: '<id-or-name>', text: 'Keep one resource and what it is linked to.' },
  tag: { type: 'string', multiple: true, value: 'name=value', text: 'Keep resources with this tag; name alone matches any value. Repeatable.' },
  // render
  ...(ICONS ? { [ICONS]: { type: 'string', value: '<zip-or-folder>', text: 'Icon package to draw resource icons from.' } } : {}),
  'no-findings-on-diagram': { type: 'boolean', text: 'Leave the finding markers off the diagrams.' },
  jobs: { type: 'string', value: '<n>', text: 'How many diagrams to lay out at once, 1 to 64 (default: one core left free, at most 8).' },
  'no-classic': { type: 'boolean', text: 'Leave out the architecture diagrams; keep the atlas diagrams, details and explorer.' },
  'no-atlas': { type: 'boolean', text: 'Leave out the atlas diagrams.' },
  split: { type: 'string', value: 'auto|always|never', text: 'Write the details as one page per group: when large (auto), always or never.' },
  detail: { type: 'string', value: '<level>', text: 'How much to show. render: overview, standard or full. document: summary, standard or full.' },
  compare: { type: 'string', value: '<earlier.json>', text: 'An earlier inventory: mark or list what changed since then.' },
  layout: { type: 'string', multiple: true, value: '<file.layout.json>', text: 'Positions you moved and saved in an atlas diagram. Repeatable.' },
  'diagram-template': { type: 'string', value: '<file.json>', text: 'Types, detail, overlays and colours of the atlas diagrams.' },
  'app-tag': { type: 'string', value: '<tagName>', text: 'Group resources into applications by the value of this tag.' },
  'app-pattern': { type: 'string', value: '<regex>', text: 'Group resources into applications by a pattern on their names.' },
  depth: { type: 'string', value: '<n>', text: 'How many links to follow from a resource.' },
  // report, document, export
  type: { type: 'string', value: '<type>', text: 'details, summary, governance, audit, network, cost or all (default: details).' },
  'cost-tag': { type: 'string', value: '<name>', text: 'With --type cost: split the cost by the values of this tag.' },
  format: { type: 'string', value: '<list>', text: 'Formats to write, comma-separated, or all. The usage line names them.' },
  'plain-shapes': { type: 'boolean', text: 'Draw diagram exports with plain shapes instead of icons.' },
  profile: { type: 'string', value: '<name>', text: 'document: a ready-made cut of sections. run, config, schedule: a profile of the configuration.' },
  sections: { type: 'string', value: 'a,b,c', text: 'Sections to include, by name, in this order.' },
  exclude: { type: 'string', value: 'x,y', text: 'Sections to leave out.' },
  template: { type: 'string', value: '<file.json>', text: 'Titles, order, intro text and layout of the document.' },
  list: { type: 'boolean', text: 'List every section and profile, and write nothing.' },
  rules: { type: 'string', value: '<file.json>', text: 'Your own rule file: its results are added as potential findings.' },
  'rule-set': { type: 'string', value: '<name>', text: 'Apply one named set of the rule file.' },
  logo: { type: 'string', value: '<image file>', text: 'Your logo on the cover: png, jpg, gif or svg.' },
  organization: { type: 'string', value: '<name>', text: 'Your organisation on the cover.' },
  organisation: { type: 'string', value: '<name>', text: 'The same as --organization.' },
  accent: { type: 'string', value: '<#rrggbb>', text: 'Accent colour of reports and documents.' },
  classification: { type: 'string', value: '<text>', text: 'A marking such as "Confidential" on every page.' },
  // search, trace, findings
  kind: { type: 'string', value: '<word>', text: 'search: a resource type, its last part or its label. findings: exposure, unused, permission, ... (comma-separated).' },
  category: { type: 'string', value: '<word>', text: 'search: a resource category. findings: cost, security, reliability, performance or operational-excellence.' },
  region: { type: 'string', value: '<name>', text: 'Keep resources in this region.' },
  severity: { type: 'string', value: '<list>', text: 'high, medium, low or info, comma-separated.' },
  source: { type: 'string', value: '<name>', text: 'Keep findings from one source, as --json names it.' },
  'with-findings': { type: 'boolean', text: 'Keep resources that have a finding.' },
  'min-cost': { type: 'string', value: '<n>', text: 'Keep resources that cost at least this much in the period (needs cost in the inventory).' },
  unresolved: { type: 'boolean', text: 'Include resources that are linked to but are not in the inventory.' },
  to: { type: 'string', value: '<resource>', text: 'Show the chain of links from the resource to this one.' },
  // snapshot
  store: { type: 'string', value: '<folder>', text: 'The snapshot store to use.' },
  label: { type: 'string', value: '<text>', text: 'A note kept with the snapshot.' },
  since: { type: 'string', value: '<id|date>', text: 'Compare the newest snapshot with the first one at or after this.' },
  keep: { type: 'string', value: '<n>', text: 'prune: keep the newest n snapshots.' },
  'older-than': { type: 'string', value: '<days>', text: 'prune: remove snapshots older than this many days.' },
  'dry-run': { type: 'boolean', text: 'prune: only show what would be removed (the default without --yes).' },
  yes: { type: 'boolean', text: 'prune: really remove.' },
  all: { type: 'boolean', text: 'export: every snapshot.' },
  repair: { type: 'boolean', text: 'verify: write the manifest again from the files.' },
  // run, config, schedule, serve
  config: { type: 'string', value: '<file>', text: 'Read this configuration file instead of spartanatlas.config.json in the current folder.' },
  'no-config': { type: 'boolean', text: 'Read no configuration file.' },
  'log-format': { type: 'string', value: 'text|json', text: 'How log lines are written (default: text).' },
  'log-file': { type: 'string', value: '<path>', text: 'Also write the log to this file.' },
  quiet: { type: 'boolean', text: 'Write the log only to --log-file.' },
  'no-diagrams': { type: 'boolean', text: 'Skip the diagrams step.' },
  force: { type: 'boolean', text: 'config init: replace an existing file.' },
  every: { type: 'string', value: 'day|week', text: 'How often the schedule runs.' },
  at: { type: 'string', value: 'HH:MM', text: 'The time of day it runs.' },
  weekday: { type: 'string', value: 'mon..sun', text: 'With --every week: the day (default: mon).' },
  'discover-args': { type: 'string', value: '<text>', text: 'Options for discovery, as one text (or give them after --).' },
  'no-discover': { type: 'boolean', text: 'Leave discovery out of the printed schedule.' },
  dir: { type: 'string', value: '<folder>', text: 'The SpartanAtlas folder the printed schedule starts in.' },
  port: { type: 'string', value: '<n>', text: 'Port to listen on, 0 to 65535 (0: any free port).' },
  host: { type: 'string', value: '<address>', text: 'Address to listen on (default: 127.0.0.1).' },
  'allow-remote': { type: 'boolean', text: 'Allow --host to be an address other computers can reach.' },
  // everywhere
  help: { type: 'boolean', short: 'h', text: 'Show this help.' },
  version: { type: 'boolean', text: 'Print the version.' },
};

// The same options under each provider's own names (see the provider profile).
for (const [alias, neutral] of Object.entries(cliAliases())) OPTIONS[alias] = { type: 'string', value: OPTIONS[neutral].value, text: `The same as --${neutral}.`, aliasOf: neutral };

const SELECTION = ['account', 'group', 'resource', 'tag'];
const BRANDING = ['logo', 'organization', 'organisation', 'accent', 'classification', 'config'];
const RULES = ['rules', 'rule-set'];
const ICON = ICONS ? [ICONS] : [];
/** Accepted by every command. */
export const COMMON_OPTIONS = ['no-config', 'help'];

/**
 * Every command: what it is for, its arguments, the options it accepts and an example.
 * `ownSelectionMessage`: the command explains itself why it cannot be narrowed (see refuseSelection).
 */
export const COMMANDS = {
  render: { text: 'Draw the diagrams, with an index, the explorer and the report pages beside them.', args: '<inventory.json>',
    options: ['out', ...ICON, 'title', 'no-findings-on-diagram', 'jobs', 'no-classic', 'no-atlas', 'split', 'detail', 'compare', 'layout', 'diagram-template', 'app-tag', 'app-pattern', 'depth', ...SELECTION, ...BRANDING],
    example: `render ${SAMPLE} --out out/atlas/index.html` },
  explore: { text: 'Write the explorer on its own: one offline page to search, filter and trace.', args: '<inventory.json>',
    options: ['out', 'title', ...SELECTION, ...BRANDING], example: `explore ${SAMPLE} --out out/explore.html` },
  report: { text: 'Write a report as HTML and PDF.', args: '<inventory.json>',
    options: ['type', 'out', 'html-only', 'split', 'cost-tag', 'title', ...SELECTION, ...RULES, ...BRANDING], example: `report ${SAMPLE} --type summary --out out/reports/summary.pdf` },
  document: { text: 'Write technical documentation from named sections (HTML, Word, Markdown, PDF).', args: '<inventory.json>',
    options: ['profile', 'sections', 'exclude', 'format', 'out', 'detail', 'compare', 'template', 'app-tag', 'title', 'list', ...SELECTION, ...RULES, ...BRANDING], example: `document ${SAMPLE} --profile it-admin --out out/docs` },
  export: { text: 'Write spreadsheets, editable diagrams, pictures and structured JSON.', args: '<inventory.json>',
    options: ['format', 'out', 'plain-shapes', ...ICON, 'title', ...SELECTION, ...RULES, ...BRANDING], example: `export ${SAMPLE} --format xlsx,csv --out out/export` },
  diff: { text: 'Compare two inventories and write the change report.', args: '<earlier.json> <later.json>', ownSelectionMessage: true,
    options: ['out', 'html-only', 'json', 'title', ...BRANDING], example: `diff ${SAMPLE.replace('inventory.json', 'baseline.json')} ${SAMPLE} --json` },
  snapshot: { text: 'Keep a local history of inventories and compare them.', args: '<save|list|show|compare|timeline|report|prune|export|import|verify> [...]',
    options: ['store', 'label', 'json', 'since', 'out', 'html-only', 'title', 'keep', 'older-than', 'dry-run', 'yes', 'all', 'repair', ...BRANDING], example: `snapshot save ${SAMPLE} --store out/history --label "first"` },
  search: { text: 'List resources that match text and filters.', args: '<inventory.json> [text]',
    options: ['kind', 'category', 'region', 'with-findings', 'severity', 'min-cost', 'unresolved', 'json', ...SELECTION], example: `search ${SAMPLE} --with-findings --severity high` },
  trace: { text: 'Show what a resource depends on and what could be affected by it.', args: '<inventory.json> <resource>', ownSelectionMessage: true,
    options: ['to', 'depth', 'json'], example: `trace ${SAMPLE} ${PROFILE.cli.sampleResource}` },
  findings: { text: 'List findings: reported by the provider, and potential ones read from configuration.', args: '<inventory.json>',
    options: ['kind', 'severity', 'category', 'source', 'json', ...SELECTION, ...RULES, 'config'], example: `findings ${SAMPLE} --severity high,medium` },
  access: { text: 'Role assignments, policy and locks on a resource, group or account, and above it.', args: '<inventory.json> [resource|group|account]', ownSelectionMessage: true,
    options: ['json'], example: `access ${SAMPLE} ${PROFILE.cli.sampleResource}` },
  coverage: { text: 'Say which resource types are handled, and how much of an inventory that covers.', args: '[inventory.json]', ownSelectionMessage: true,
    options: ['json'], example: `coverage ${SAMPLE}` },
  graph: { text: 'Write only the provider-neutral graph.', args: '<inventory.json>', options: ['out'], example: `graph ${SAMPLE} --out out/graph.json` },
  validate: { text: 'Check a graph file against the SpartanAtlas graph rules.', args: '<graph.json>', options: [], example: 'validate out/graph.json' },
  run: { text: 'Unattended: write everything the configuration asks for, save a snapshot, leave run.json.', args: '<inventory.json | folder>', automation: true,
    options: ['profile', 'config', 'out', 'html-only', 'no-diagrams', 'jobs', 'log-format', 'log-file', 'quiet', 'compare', ...RULES, ...SELECTION], example: `run ${SAMPLE} --out out/run --html-only` },
  config: { text: 'Create, show and check spartanatlas.config.json.', args: 'init|show|validate', automation: true,
    options: ['config', 'profile', 'force'], example: 'config validate' },
  schedule: { text: 'Print a schedule for you to install yourself. Installs nothing.', args: 'print [-- <discovery options>]', automation: true,
    options: ['every', 'at', 'weekday', 'profile', 'config', 'no-discover', 'discover-args', 'dir'], example: 'schedule print --every week --at 06:15 --weekday fri' },
  serve: { text: 'Optional local REST API: read-only, on this computer, with a bearer token.', args: '<inventory.json> | --store <folder>', automation: true,
    options: ['store', 'port', 'host', 'allow-remote', 'log-format', 'log-file', ...SELECTION], example: `serve ${SAMPLE} --port 8080` },
  doctor: { text: 'Report what is installed and whether discovery is ready. Contacts nothing.', args: '', options: [], example: 'doctor' },
};

export const COMMAND_NAMES = Object.keys(COMMANDS);
export const AUTOMATION_COMMAND_NAMES = COMMAND_NAMES.filter((name) => COMMANDS[name].automation);

/** The neutral option and each provider name for it, in help order. */
const withAliases = (names) => names.flatMap((name) => [name, ...Object.keys(OPTIONS).filter((o) => OPTIONS[o].aliasOf === name)]);

/** Every option a command accepts, the common ones last. */
export function optionsOf(command) {
  return [...new Set([...withAliases(COMMANDS[command].options), ...COMMON_OPTIONS])];
}

/** The `options` of parseArgs: every option of the table. */
export function parseOptions() {
  return Object.fromEntries(Object.entries(OPTIONS).map(([name, o]) => [name, { type: o.type, ...(o.short ? { short: o.short } : {}), ...(o.multiple ? { multiple: true } : {}) }]));
}

/**
 * Options that were given and that the command does not accept. A command that says
 * itself why it cannot be narrowed keeps that message for the narrowing options.
 */
export function optionsNotAccepted(command, values) {
  if (!COMMANDS[command]) return [];
  const accepted = new Set(optionsOf(command));
  const own = COMMANDS[command].ownSelectionMessage ? new Set(withAliases(SELECTION)) : new Set();
  return Object.keys(values).filter((name) => values[name] !== undefined && !accepted.has(name) && !own.has(name));
}

const flag = (name) => `${OPTIONS[name].short ? `-${OPTIONS[name].short}, ` : ''}--${name}${OPTIONS[name].value ? ` ${OPTIONS[name].value}` : ''}`;

/** The help of one command: what it does, its usage line, each option with one line, an example. */
export function commandHelp(command) {
  const c = COMMANDS[command];
  const names = optionsOf(command);
  const width = Math.min(34, Math.max(...names.map((n) => flag(n).length)));
  const line = (n) => (flag(n).length > width ? `  ${flag(n)}\n  ${' '.repeat(width)}  ${OPTIONS[n].text}` : `  ${flag(n).padEnd(width)}  ${OPTIONS[n].text}`);
  return [
    `spartanatlas ${command}: ${c.text}`,
    '',
    'Usage:',
    `  spartanatlas ${command}${c.args ? ` ${c.args}` : ''} [options]`,
    '',
    'Options:',
    ...names.map(line),
    '',
    'Example:',
    `  spartanatlas ${c.example}`,
    '',
    'Everything: spartanatlas --help',
  ].join('\n');
}

/** One line for a command that does not exist. */
export const unknownCommandText = (name) => `unknown command "${String(name).slice(0, 40)}". Commands: ${COMMAND_NAMES.join(', ')}. Run "spartanatlas help <command>" for one of them.`;
