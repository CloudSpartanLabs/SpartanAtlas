// Commands for unattended use: `config`, `run`, `schedule` and `serve`.
//
//   config    create, show and check spartanatlas.config.json
//   run       the headless pipeline: one inventory in, diagrams, reports, exports,
//             a snapshot and run.json out. Never runs discovery, never signs in.
//   schedule  PRINTS a crontab line, a systemd timer and a Task Scheduler command.
//             It installs, registers and changes nothing.
//   serve     the optional local, read-only REST API. Off unless started.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resourceListIncomplete, NOT_NONE } from './empty-inventory.mjs';
import { resourceCounts } from '../graph/child-records.mjs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeInventory, defaultProfile, optionValue } from '../providers/registry.mjs';
import { selectGraph } from '../graph/filter.mjs';
import { parseTagFilter } from '../analysis/search.mjs';
import { costState } from '../analysis/cost.mjs';
import { REPORT_TYPES } from './commands.mjs';
import { graphWithUserRules } from './rules.mjs';
import { RulesError, loadRules } from '../analysis/rules.mjs';
import { loadLogo } from '../report/branding.mjs';
import { loadTemplate } from '../report/document-template.mjs';
import { AutomationError, ERROR_CODES, createLogger, safeText } from '../automation/log.mjs';
import { SELECTION_NAMES, CONFIG_FILE, CONFIG_SCHEMA, PROFILE_NAME, findConfig, loadConfig, resolveSettings, sampleConfig, validateConfig, pathsOutside } from '../automation/config.mjs';
import { outsideFolderText } from '../util/local-config.mjs';
import { EXIT, loadSnapshotApi, resolveInventory, runPipeline } from '../automation/run.mjs';
import { readJobs } from '../render/pool.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const print = (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);

export const AUTOMATION_COMMANDS = ['config', 'run', 'schedule', 'serve'];

export const AUTOMATION_USAGE = `Usage:
  spartanatlas config init [--config <file>] [--force]
  spartanatlas config show [--config <file>] [--profile <name>]
  spartanatlas config validate [--config <file>]
  spartanatlas run <inventory.json | folder> [--profile <name>] [--config <file>] [--out <folder>]
                   [--html-only] [--no-diagrams] [--log-format text|json] [--log-file <path>] [--quiet]
                   [--rules <file.json>] [--rule-set <name>] [--compare <earlier.json>] [--no-config]
  spartanatlas schedule print --every day|week --at HH:MM [--weekday mon..sun] [--profile <name>] [--config <file>]
                   [--no-discover] [--dir <SpartanAtlas folder>] [-- <discovery options>]
  spartanatlas serve <inventory.json> | --store <folder> [--port <n>] [--host 127.0.0.1] [--allow-remote]
                   [--log-format text|json] [--log-file <path>]

Exit codes of run: 0 everything written; 2 usage or configuration; 3 inventory missing,
empty or selection matches nothing; 4 a diagram, report, export or document step failed or
the PDF of a report could not be printed; 5 the snapshot could not be saved or compared; 1 anything else.
Details, the configuration file and the error codes: docs/automation.md`;

/** Read an inventory and narrow it to a selection, with the exit codes and error codes of `run`. */
function loadSelected(inventoryPath, selection) {
  let text;
  try { text = readFileSync(inventoryPath, 'utf8'); } catch (err) {
    throw new AutomationError('SA_INVENTORY_NOT_FOUND', `The inventory ${basename(inventoryPath)} cannot be read (${err.code ?? 'error'}).`, { exitCode: EXIT.INVENTORY });
  }
  let full;
  try {
    JSON.parse(text);
    full = normalizeInventory(text, { sourcePath: basename(inventoryPath) });
  } catch (err) {
    // The parser's message can quote the text around a mistake; only its first line is kept, made safe.
    throw new AutomationError('SA_INVENTORY_INVALID', `${basename(inventoryPath)} is not a SpartanAtlas inventory: ${safeText(String(err.message).split('\n').slice(0, 4).join(' '))}`, { exitCode: EXIT.INVENTORY });
  }
  if (full.nodes.length === 0) throw new AutomationError('SA_INVENTORY_EMPTY', `${basename(inventoryPath)} lists no resources, so there is nothing to produce. If you expected resources, ${defaultProfile().cli.discovery.readerHint}.${resourceListIncomplete(full) ? ` ${NOT_NONE}` : ''}`, { exitCode: EXIT.INVENTORY });
  let tags = null;
  if (selection.tags?.length) {
    const parsed = parseTagFilter(selection.tags);
    tags = Object.keys(parsed).length ? parsed : null;
  }
  const { graph, problems } = selectGraph(full, { resource: selection.resource ?? undefined, group: selection[SELECTION_NAMES.group] ?? undefined, account: selection[SELECTION_NAMES.account] ?? undefined, tags });
  if (problems.length) throw new AutomationError('SA_SELECTION_EMPTY', problems.map((p) => safeText(p)).join(' '), { exitCode: EXIT.INVENTORY });
  if (graph.nodes.length === 0) throw new AutomationError('SA_SELECTION_EMPTY', 'The selection matches no resource in the inventory.', { exitCode: EXIT.INVENTORY });
  return { graph, full };
}

const loggerFor = (values, { quiet = false } = {}) => createLogger({
  format: values['log-format'] ?? 'text',
  file: values['log-file'] ?? null,
  stream: quiet ? null : process.stdout,
});

// ---- config ---------------------------------------------------------------------------

/**
 * The files a configuration names, read the way the commands that use them read them: the
 * logo, the rule file and every document template (top level and in each profile). Paths
 * are relative to the configuration file.
 * @returns {{ warnings: { path, code, message }[], problems: { path, code, message }[] }}
 *   A logo that cannot be used is a warning: everything is still written, without it.
 *   A rule file or a template that cannot be used is a problem: what needs it cannot be written.
 */
export function checkConfigFiles({ config, baseDir }) {
  const warnings = []; const problems = [];
  const at = (p) => (isAbsolute(p) ? p : resolve(baseDir, p));
  const reason = (err) => safeText(String(err?.message ?? err).split('\n')[0]);
  if (typeof config.branding?.logo === 'string') {
    try { loadLogo(config.branding.logo, { cwd: baseDir }); } catch (err) { warnings.push({ path: 'branding.logo', code: 'SA_BRANDING_UNUSABLE', message: `${reason(err)} Reports and documents are written without it.` }); }
  }
  if (typeof config.rules?.file === 'string') {
    try { loadRules(at(config.rules.file), { shown: config.rules.file }); } catch (err) { problems.push({ path: 'rules.file', code: 'SA_RULES_INVALID', message: reason(err) }); }
  }
  const lists = [[['documents'], config.documents], ...Object.entries(config.profiles ?? {}).map(([name, p]) => [['profiles', name, 'documents'], p?.documents])];
  for (const [where, list] of lists) {
    (Array.isArray(list) ? list : []).forEach((d, i) => {
      if (typeof d?.template !== 'string') return;
      try { loadTemplate(at(d.template), { shown: d.template }); } catch (err) { problems.push({ path: `${where.join('.')}[${i}].template`, code: 'SA_DOCUMENT_INVALID', message: reason(err) }); }
    });
  }
  return { warnings, problems };
}

function configCmd(ctx, [action], values) {
  if (action === 'init') {
    const file = resolve(values.config ?? CONFIG_FILE);
    if (existsSync(file) && !values.force) throw new AutomationError('SA_CONFIG_EXISTS', `${values.config ?? CONFIG_FILE} already exists. It was left as it is. Use --force to replace it, or --config <file> to write somewhere else.`, { exitCode: EXIT.USAGE });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(sampleConfig(), null, 2) + '\n');
    return print([
      `Wrote ${values.config ?? CONFIG_FILE}`,
      '  A starting point with fictional names: edit the output folder, the reports and the profiles.',
      '  It never holds credentials: a key or value that looks like one is refused.',
      '  Check it with: spartanatlas config validate',
    ].join('\n'));
  }
  if (action === 'validate') {
    const file = findConfig({ path: values.config ?? null });
    if (!file) throw new AutomationError('SA_CONFIG_NOT_FOUND', `No ${CONFIG_FILE} in this folder. Create one with: spartanatlas config init`, { exitCode: EXIT.USAGE });
    const loaded = loadConfig({ path: values.config ?? null });
    const profiles = Object.keys(loaded.config.profiles ?? {});
    // The file is well formed; now the files it names, as the commands that use them would read them.
    const files = checkConfigFiles(loaded);
    if (files.problems.length) throw new AutomationError('SA_CONFIG_INVALID', `${values.config ?? CONFIG_FILE} names a file that cannot be used:\n${files.problems.map((p) => `  - ${p.path}: ${p.message} [${p.code}]`).join('\n')}`, { exitCode: EXIT.USAGE });
    return print([
      `${values.config ?? CONFIG_FILE}: valid ${CONFIG_SCHEMA}`,
      `  profiles: ${profiles.length ? profiles.join(', ') : 'none'}`,
      ...loaded.warnings.map((w) => `  note: ${w.path}: ${w.message}`),
      ...files.warnings.map((w) => `  warning: ${w.path}: ${w.message} [${w.code}]`),
    ].join('\n'));
  }
  if (action === 'show') {
    const loaded = loadConfig({ path: values.config ?? null });
    const settings = resolveSettings(loaded, values.profile ?? null);
    return print(JSON.stringify({
      file: loaded.path,
      note: loaded.path ? undefined : `No ${CONFIG_FILE} found: these are the defaults.`,
      profiles: Object.keys(loaded.config.profiles ?? {}),
      settings,
      warnings: loaded.warnings.length ? loaded.warnings : undefined,
    }, null, 2));
  }
  throw new AutomationError('SA_USAGE', `config needs one of: init, show, validate.\n\n${AUTOMATION_USAGE}`, { exitCode: EXIT.USAGE });
}

// ---- run ------------------------------------------------------------------------------

async function runCmd(ctx, [given, ...extra], values) {
  const logger = loggerFor(values, { quiet: Boolean(values.quiet) });
  try {
    if (values.quiet && !values['log-file']) throw new AutomationError('SA_USAGE', '--quiet writes the log only to a file, so it needs --log-file <path>.', { exitCode: EXIT.USAGE });
    if (!given) throw new AutomationError('SA_USAGE', `run needs an inventory file, or a folder of inventories to take the newest from.\n\n${AUTOMATION_USAGE}`, { exitCode: EXIT.USAGE });
    if (extra.length) throw new AutomationError('SA_USAGE', 'run reads one inventory. Give one file or one folder.', { exitCode: EXIT.USAGE });
    // --jobs is checked here, by the rule of render, so a bad value stops the run before any step starts.
    const jobs = values.jobs === undefined ? null : readJobs(values.jobs, (message) => { throw new AutomationError('SA_USAGE', message, { exitCode: EXIT.USAGE }); });
    const loaded = values['no-config'] ? { path: null, baseDir: process.cwd(), config: { schema: CONFIG_SCHEMA }, warnings: [] } : loadConfig({ path: values.config ?? null });
    for (const w of loaded.warnings) logger.warn('config', `${w.path}: ${w.message}`);
    const settings = resolveSettings(loaded, values.profile ?? null);
    // The file in the current folder was not named on the command line: say that it is used, as the other commands do,
    // and do not let it name a path outside its folder (the snapshot store is an unredacted copy of the inventory).
    if (loaded.path && !values.config) {
      process.stderr.write(`spartanatlas: using ./${CONFIG_FILE} from the current folder (run settings). --no-config ignores it.\n`);
      const outside = pathsOutside(settings, loaded.baseDir);
      if (outside.length) throw new AutomationError('SA_CONFIG_INVALID', outsideFolderText(`./${CONFIG_FILE}`, outside.join('", "')), { exitCode: EXIT.USAGE });
    }
    // The command line wins over the file for these.
    if (values['html-only']) settings.pdf = false;
    if (values['no-diagrams']) settings.diagrams = false;
    const account = optionValue(values, 'account'); const group = optionValue(values, 'group');
    if (account || group || values.resource || values.tag?.length) {
      settings.selection = { [SELECTION_NAMES.account]: account ?? null, [SELECTION_NAMES.group]: group ?? null, resource: values.resource ?? null, tags: values.tag ?? [] };
    }
    const inv = resolveInventory(given);
    if (inv.pickedFrom) logger.info('run', 'Newest inventory in the folder chosen', { inventoryFile: basename(inv.path) });
    const { graph } = loadSelected(inv.path, settings.selection);
    // Your own rules: --rules, else "rules" in the configuration. Checked once here, so a bad file stops the run before anything is written.
    let rules = values.rules ? { file: resolve(values.rules), shown: values.rules, set: values['rule-set'] ?? null } : settings.rules ? { ...settings.rules, shown: basename(settings.rules.file), set: values['rule-set'] ?? settings.rules.set } : null;
    if (values['rule-set'] && !rules) throw new AutomationError('SA_USAGE', '--rule-set needs a rule file: add --rules <file>, or "rules" in the configuration.', { exitCode: EXIT.USAGE });
    if (rules) {
      try {
        const result = graphWithUserRules({ graph, inventory: ctx.loadInventory(inv.path) }, rules).rules;
        rules = { ...rules, count: result.rules, findings: result.findings.length };
        logger.info('run', 'Your own rules are applied to the reports, exports and documents, as potential findings', { rules: result.rules, potentialFindings: result.findings.length });
      } catch (err) {
        if (err instanceof RulesError) throw new AutomationError('SA_RULES_INVALID', err.message, { exitCode: EXIT.USAGE });
        throw err;
      }
    }
    if (values.compare !== undefined && !existsSync(resolve(values.compare))) throw new AutomationError('SA_INVENTORY_NOT_FOUND', `Inventory to compare with not found: ${safeText(values.compare)}`, { exitCode: EXIT.INVENTORY });
    const snapshots = settings.store ? await loadSnapshotApi() : null;
    const { exitCode } = await runPipeline({
      inventoryPath: inv.path, settings, graph, reportTypes: REPORT_TYPES, hasCost: costState(graph).available,
      logger, outDir: values.out ?? null, configPath: loaded.path, generator: ctx.generator, snapshots, jobs: jobs ?? settings.jobs, rules, compareWith: values.compare ? resolve(values.compare) : null, notices: loaded.path ? checkConfigFiles(loaded).warnings : [],
      onProblem: (step, message) => process.stderr.write(`spartanatlas: ${step}: ${message}\n`),
    });
    process.exitCode = exitCode;
  } catch (err) {
    if (!(err instanceof AutomationError)) {
      logger.error('run', 'Unexpected error', { code: 'SA_INTERNAL' });
      throw err;
    }
    // The log gets the stable text of the code; the full reason, which can name what is in the inventory, goes to the terminal.
    logger.error('run', ERROR_CODES[err.code] ?? 'Error', { code: err.code, exitCode: err.exitCode });
    ctx.fail(`${err.message} [${err.code}]`, err.exitCode);
  }
}

// ---- schedule ---------------------------------------------------------------------------

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;        // POSIX shell
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;            // PowerShell
const SAFE_DISCOVER_ARGS = /^[A-Za-z0-9 _=.,:/@{}-]*$/;

/**
 * The text `schedule print` writes. Pure: it reads nothing and changes nothing.
 * @param {object} o
 *   every 'day'|'week'; at 'HH:MM' (24 hour, local time of the computer that runs it); weekday for 'week'
 *   profile, configPath   passed to `run`
 *   dir                   the SpartanAtlas folder the schedule runs in
 *   node                  path of the Node.js program to use
 *   discover              false: only `run`, on whatever inventory is newest in `inventories/`
 *   discoverArgs          options for discovery, for example the options that read every account
 *   discoveryProfile      a discovery profile file named by the profile: passed to discovery as -Profile <file>
 *   prune                 { store, keep, days } from the configuration's retention: adds `snapshot prune` after the run
 *   platform              process.platform; decides which paths are real and which are examples
 */
export function scheduleText({ every, at, weekday = 'mon', profile = null, configPath = null, dir = ROOT, node = process.execPath, discover = true, discoverArgs = '', discoveryProfile = null, prune = null, platform = process.platform } = {}) {
  const usage = (m) => new AutomationError('SA_USAGE', m, { exitCode: EXIT.USAGE });
  if (!['day', 'week'].includes(every)) throw usage('--every must be day or week.');
  const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(at ?? ''));
  if (!time) throw usage('--at must be a time as HH:MM in 24-hour form, for example --at 06:15.');
  const day = String(weekday).toLowerCase().slice(0, 3);
  if (!WEEKDAYS.includes(day)) throw usage('--weekday must be one of: mon, tue, wed, thu, fri, sat, sun.');
  if (profile !== null && !PROFILE_NAME.test(profile)) throw usage('--profile must be a profile name: letters, digits, "-" and "_".');
  if (!SAFE_DISCOVER_ARGS.test(discoverArgs)) throw usage('Discovery options may hold letters, digits, spaces and - _ = . , : / @ { } only. Quotes, $ ; & | and the like are refused: this text goes into a command you will install.');
  for (const [what, p] of [['--dir', dir], ['--config', configPath], ['The snapshot store', prune?.store], ['The discovery profile file', discoveryProfile]]) {
    if (p && /[\r\n\u0000"]/.test(p)) throw usage(`${what} has a line break or a double quote, which a schedule entry cannot hold safely.`);
  }
  const [hh, mm] = [time[1], time[2]];
  const name = `spartanatlas${profile ? `-${profile}` : ''}`;
  const win = platform === 'win32';
  const args = discoverArgs.trim().replace(/\s+/g, ' ');
  // Discovery is the provider's own script; a provider without one is scheduled without discovery.
  const { discovery } = defaultProfile().cli;
  if (!discovery.script) discover = false;
  // Explicit options come after the profile file: discovery lets explicit parameters win.
  const discoveryCommand = (nodeCmd, profileFile) => `${nodeCmd} scripts/pwsh.mjs -NoProfile -File ${discovery.script}${profileFile ? ` -Profile ${profileFile}` : ''}${args ? ` ${args}` : ''}`;

  // Linux and macOS. On Windows these are examples with a placeholder folder.
  const pDir = win ? '$HOME/SpartanAtlas' : dir;
  const pNode = win ? 'node' : shq(node);
  const pConfig = configPath && win ? `$HOME/SpartanAtlas/${basename(configPath)}` : configPath;
  const pQuote = win ? (s) => `"${s}"` : shq;
  const pRun = `${pNode} bin/spartanatlas.mjs ${[
    'run', 'inventories',
    ...(profile ? [`--profile=${profile}`] : []),
    ...(pConfig ? [`--config=${pQuote(pConfig)}`] : []),
    '--log-format=json', `--log-file=${pQuote(`out/logs/${name}.jsonl`)}`, '--quiet',
  ].join(' ')}`;
  const pruneOptions = (store) => ['snapshot', 'prune', `--store=${store}`, ...(prune.keep ? [`--keep=${prune.keep}`] : []), ...(prune.days ? [`--older-than=${prune.days}`] : []), '--yes'].join(' ');
  const pPrune = prune ? ` && ${pNode} bin/spartanatlas.mjs ${pruneOptions(pQuote(win ? '$HOME/SpartanAtlas/snapshots' : prune.store))}` : '';
  const pProfile = discoveryProfile ? pQuote(win ? `$HOME/SpartanAtlas/${basename(discoveryProfile)}` : discoveryProfile) : null;
  const pChain = `${discover ? `${discoveryCommand(pNode, pProfile)} && ` : ''}${pRun}${pPrune}`;
  const cronTime = `${Number(mm)} ${Number(hh)} * * ${every === 'week' ? WEEKDAYS.indexOf(day) : '*'}`;
  // In a crontab "%" ends the command, so it is written "\%".
  const cronLine = `${cronTime} cd ${pQuote(pDir)} && ${pChain}`.replace(/%/g, '\\%');
  const calendar = `${every === 'week' ? `${day[0].toUpperCase()}${day.slice(1)} ` : ''}*-*-* ${hh}:${mm}:00`;
  // Inside ExecStart="...": \ and " are escaped, "$" is "$$" and "%" is "%%".
  const unitQuote = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '$$$$').replace(/%/g, '%%');
  const when = every === 'week' ? `every ${day[0].toUpperCase()}${day.slice(1)} at ${hh}:${mm}` : `every day at ${hh}:${mm}`;

  // Windows. Elsewhere these are examples with a placeholder folder.
  const wDir = win ? dir : '%USERPROFILE%\\SpartanAtlas';
  const wDirPs = win ? psq(dir) : '"$env:USERPROFILE\\SpartanAtlas"';
  const wConfig = configPath ? (win ? psq(configPath) : `"$env:USERPROFILE\\SpartanAtlas\\${basename(configPath)}"`) : null;
  const wRun = `node bin/spartanatlas.mjs ${[
    'run', 'inventories',
    ...(profile ? [`--profile=${profile}`] : []),
    ...(wConfig ? [`--config=${wConfig}`] : []),
    '--log-format=json', `--log-file=out/logs/${name}.jsonl`, '--quiet',
  ].join(' ')}`;
  const script = `${wDir}\\${name}.ps1`;
  const taskRun = `pwsh.exe -NoProfile -NonInteractive -File \\"${script}\\"`;
  const schtasks = `schtasks /Create /TN "SpartanAtlas\\${profile ?? 'run'}" /SC ${every === 'week' ? `WEEKLY /D ${day.toUpperCase()}` : 'DAILY'} /ST ${hh}:${mm} /TR "${taskRun}"`;

  const lines = [
    `# SpartanAtlas schedule: ${when} (local time of the computer that runs it)${profile ? `, profile "${profile}"` : ''}.`,
    '# Nothing was installed, registered or changed. Copy the entry for your system and',
    '# install it yourself; remove it the same way.',
    '#',
    discover
      ? discovery.scheduleNote
      : `# Discovery is not part of this entry (--no-discover): each run uses the newest inventory\n# already in inventories/. Run discovery separately: ${discovery.doc}.`,
    ...(discoveryProfile && discover ? [`# Discovery reads its options from the profile's discovery file (-Profile ${basename(discoveryProfile)}); options written after it win.`] : []),
    ...(prune ? ['# The configuration sets a retention for snapshots, so the entry ends with "snapshot prune --yes",', '# which deletes the snapshots beyond it. Remove that part to keep every snapshot.'] : []),
    `# The log of each run is appended to out/logs/${name}.jsonl; each run's summary is run.json in`,
    '# its output folder and last-run.json beside the runs. Exit codes: docs/automation.md.',
    ...(win ? ['# The Linux and macOS entries below use an example folder ($HOME/SpartanAtlas): adjust it.'] : ['# The Windows entry below uses an example folder (%USERPROFILE%\\SpartanAtlas): adjust it.']),
    '',
    '## Linux and macOS: crontab (add with "crontab -e")',
    ...(discover ? ['# pwsh must be on the PATH cron uses, or set SPARTANATLAS_PWSH to its full path in the crontab.'] : []),
    cronLine,
    '',
    `## Linux: systemd timer (two files in ~/.config/systemd/user/, then:`,
    `##   systemctl --user daemon-reload && systemctl --user enable --now ${name}.timer)`,
    `# ${name}.service`,
    '[Unit]',
    `Description=SpartanAtlas scheduled run${profile ? ` (${profile})` : ''}`,
    '',
    '[Service]',
    'Type=oneshot',
    `WorkingDirectory=${pDir.replace(/%/g, '%%')}`,
    `ExecStart=/bin/sh -c "${unitQuote(pChain)}"`,
    '',
    `# ${name}.timer`,
    '[Unit]',
    `Description=SpartanAtlas schedule: ${when}`,
    '',
    '[Timer]',
    `OnCalendar=${calendar}`,
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
    '## Windows: Task Scheduler',
    `# 1. Save these lines as ${script}`,
    `#    (schtasks accepts at most 261 characters after /TR, so the commands live in a script):`,
    `Set-Location -LiteralPath ${wDirPs}`,
    ...(discover ? [discoveryCommand('node', discoveryProfile ? (win ? psq(discoveryProfile) : `"$env:USERPROFILE\\SpartanAtlas\\${basename(discoveryProfile)}"`) : null), 'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }'] : []),
    wRun,
    ...(prune ? ['if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }', `node bin/spartanatlas.mjs ${pruneOptions(win ? psq(prune.store) : '"$env:USERPROFILE\\SpartanAtlas\\snapshots"')}`] : []),
    'exit $LASTEXITCODE',
    '# 2. Create the task from a terminal (it runs as you, only while you are signed in, unless',
    '#    you change that in Task Scheduler):',
    schtasks,
    ...(taskRun.length > 261 ? [`# Note: the text after /TR is ${taskRun.length} characters; Task Scheduler accepts 261. Use a shorter folder.`] : []),
    '',
  ];
  return lines.join('\n');
}

function scheduleCmd(ctx, [action, ...after], values) {
  if (action !== 'print') throw new AutomationError('SA_USAGE', `schedule only prints: use "schedule print". It never installs a schedule.\n\n${AUTOMATION_USAGE}`, { exitCode: EXIT.USAGE });
  if (!values.every || !values.at) throw new AutomationError('SA_USAGE', 'schedule print needs --every day|week and --at HH:MM.', { exitCode: EXIT.USAGE });
  if (values['no-discover'] && (after.length || values['discover-args'])) throw new AutomationError('SA_USAGE', '--no-discover leaves discovery out, so discovery options do not apply.', { exitCode: EXIT.USAGE });
  // The configuration is read (not written) so that a wrong profile name is caught now, not at 6 in the morning.
  const loaded = loadConfig({ path: values.config ?? null });
  const settings = resolveSettings(loaded, values.profile ?? null);
  const dir = values.dir ? (isAbsolute(values.dir) ? values.dir : resolve(values.dir)) : ROOT;
  print(scheduleText({
    every: values.every, at: values.at, weekday: values.weekday ?? 'mon', profile: values.profile ?? null,
    configPath: loaded.path, dir, discover: !values['no-discover'],
    // Discovery options: everything after "--", or --discover-args="...".
    discoverArgs: [values['discover-args'] ?? '', ...after].join(' ').trim(),
    discoveryProfile: settings.discovery,
    prune: settings.store && (settings.retention.snapshots || settings.retention.days) ? { store: settings.store, keep: settings.retention.snapshots, days: settings.retention.days } : null,
  }));
}

// ---- serve ------------------------------------------------------------------------------

/** What `serve` prints once when it starts: the address, the token and, for remote access, the warning. */
export function serveBanner({ url, token, fromEnv, remote }) {
  const lines = [
    `SpartanAtlas local API: ${url}   (read-only, GET only; Ctrl+C stops it)`,
    fromEnv ? '  token: taken from SPARTANATLAS_API_TOKEN (not shown)' : `  token: ${token}`,
    ...(fromEnv ? [] : ['         shown once and kept only in memory; a new one is made at every start.']),
    `  try:   curl -H "Authorization: Bearer ${fromEnv ? '$SPARTANATLAS_API_TOKEN' : '<token>'}" ${url}/v1/summary`,
    `  what there is: ${url}/v1/openapi.json`,
  ];
  if (remote) {
    lines.push(
      '',
      'WARNING: --allow-remote. Other computers that can reach this address can connect.',
      '  The connection is plain HTTP: the token and everything the API returns can be read on',
      '  the network between them. Use it only on a network you trust, or put your own TLS',
      '  proxy in front, and stop the server when you are done.',
    );
  }
  return lines.join('\n') + '\n';
}

async function serveCmd(ctx, [inventoryPath, ...extra], values) {
  const api = await import('../server/api.mjs');
  const logger = loggerFor(values);
  let server = null;
  try {
    if (extra.length) throw new AutomationError('SA_USAGE', 'serve reads one inventory.', { exitCode: EXIT.USAGE });
    if (!inventoryPath && !values.store) throw new AutomationError('SA_USAGE', `serve needs an inventory file, or --store <folder> to serve the newest snapshot.\n\n${AUTOMATION_USAGE}`, { exitCode: EXIT.USAGE });
    let port = 0;
    if (values.port !== undefined) {
      if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535) throw new AutomationError('SA_USAGE', '--port must be a number from 0 to 65535 (0: any free port).', { exitCode: EXIT.USAGE });
      port = Number(values.port);
    }
    // Refuse a host that is not this computer before anything is read.
    const bind = api.checkBindHost(values.host ?? '127.0.0.1', { allowRemote: Boolean(values['allow-remote']) });
    const fromEnv = api.tokenFromEnv();
    const token = fromEnv ?? api.newToken();
    // The token is not needed in the environment after this, and nothing started later should inherit it.
    delete process.env[api.TOKEN_ENV];

    let listSnapshots = null;
    let source = inventoryPath ? resolveInventory(inventoryPath).path : null;
    if (values.store) {
      const snapshots = await loadSnapshotApi();
      if (!snapshots.api) throw new AutomationError('SA_SNAPSHOT_UNAVAILABLE', `--store cannot be used: ${snapshots.reason}`, { exitCode: EXIT.SNAPSHOT });
      const store = resolve(values.store);
      let entries;
      try { entries = snapshots.api.list(store); } catch (err) { throw new AutomationError('SA_SNAPSHOT_FAILED', `The snapshot store cannot be read: ${safeText(err.message)}`, { exitCode: EXIT.SNAPSHOT }); }
      if (!source) {
        const newest = entries[entries.length - 1];
        if (!newest?.inventoryPath || !existsSync(newest.inventoryPath)) throw new AutomationError('SA_INVENTORY_NOT_FOUND', 'The snapshot store holds no snapshot to serve. Save one first: spartanatlas snapshot save <inventory.json>.', { exitCode: EXIT.INVENTORY });
        source = newest.inventoryPath;
      }
      listSnapshots = async () => snapshots.api.list(store);
    }
    const { graph } = loadSelected(source, { [SELECTION_NAMES.account]: optionValue(values, 'account'), [SELECTION_NAMES.group]: optionValue(values, 'group'), resource: values.resource, tags: values.tag ?? [] });
    const version = String(ctx.generator ?? '').replace(/^SpartanAtlas\s*/, '') || '0.0.0';
    server = api.createApiServer({ graph, token, host: bind.host, port, allowRemote: bind.remote, listSnapshots, logger, version });
    const at = await server.listen();

    // The address and the token go to the terminal (stderr), once. They are never written to the log.
    process.stderr.write(serveBanner({ url: at.url, token, fromEnv: Boolean(fromEnv), remote: at.remote }));
    logger.info('serve', 'Listening', { host: at.host, port: at.port, remote: at.remote, resourceCount: resourceCounts(graph).resources, snapshots: Boolean(listSnapshots) });

    await new Promise((done) => {
      let stopping = false;
      const stop = (signal) => {
        if (stopping) return;
        stopping = true;
        logger.info('serve', 'Stopping', { signal });
        server.close().then(() => { logger.info('serve', 'Stopped'); done(); });
      };
      process.once('SIGINT', () => stop('SIGINT'));
      process.once('SIGTERM', () => stop('SIGTERM'));
      if (process.platform === 'win32') process.once('SIGBREAK', () => stop('SIGBREAK'));
    });
  } catch (err) {
    if (server) await server.close().catch(() => {});
    if (!(err instanceof AutomationError)) throw err;
    logger.error('serve', ERROR_CODES[err.code] ?? 'Error', { code: err.code, exitCode: err.exitCode });
    ctx.fail(`${err.message} [${err.code}]`, err.exitCode);
  }
}

/** Entry point from bin/spartanatlas.mjs. */
export async function main(ctx, command, rest, values) {
  try {
    if (command === 'config') return configCmd(ctx, rest, values);
    if (command === 'schedule') return scheduleCmd(ctx, rest, values);
    if (command === 'run') return await runCmd(ctx, rest, values);
    if (command === 'serve') return await serveCmd(ctx, rest, values);
    throw new AutomationError('SA_USAGE', `unknown command "${command}"`, { exitCode: EXIT.USAGE });
  } catch (err) {
    if (err instanceof AutomationError) return ctx.fail(`${err.message} [${err.code}]`, err.exitCode);
    throw err;
  }
}

export { ERROR_CODES, validateConfig };
