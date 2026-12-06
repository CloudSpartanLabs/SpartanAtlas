#!/usr/bin/env node
// Builds the GitHub wiki pages from docs/. docs/ is the source of truth: the wiki
// is regenerated on every push to main (.github/workflows/wiki.yml) and is not
// edited by hand. Contributor documents (decisions/) are not published.
//
// Usage: node scripts/build-wiki.mjs <wiki-checkout-dir>

import { readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join, posix, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/CloudSpartanLabs/SpartanAtlas';

/** Repository path to wiki page name. Order is the sidebar order. */
export const PAGES = [
  { source: 'docs/installation.md', page: 'Installation', title: 'Installation' },
  { source: 'docs/samples.md', page: 'Samples', title: 'Samples' },
  { source: 'docs/user-guide.md', page: 'User-guide', title: 'User guide' },
  { source: 'docs/intelligence.md', page: 'Explore-search-trace-and-compare', title: 'Explore, search, trace and compare' },
  { source: 'docs/diagrams.md', page: 'Diagrams', title: 'Diagrams' },
  { source: 'docs/network-topology.md', page: 'Network-topology', title: 'Network topology' },
  { source: 'docs/snapshots.md', page: 'Snapshots', title: 'Snapshots and history' },
  { source: 'docs/reports-and-exports.md', page: 'Reports-and-exports', title: 'Reports and exports' },
  { source: 'docs/documentation.md', page: 'Documentation', title: 'Documents, profiles, branding and rules' },
  { source: 'docs/automation.md', page: 'Automation', title: 'Automation, schedules, local API and Docker' },
  { source: 'docs/security-and-governance.md', page: 'Security-and-governance', title: 'Security and governance' },
  { source: 'docs/performance.md', page: 'Performance', title: 'Performance and scale' },
  { source: 'docs/platforms.md', page: 'Platforms', title: 'Linux, macOS and Windows' },
  { source: 'docs/authentication.md', page: 'Authentication', title: 'Authentication and permissions' },
  { source: 'docs/azure-discovery.md', page: 'Azure-discovery', title: 'Azure discovery' },
  { source: 'docs/azure-coverage.md', page: 'Azure-coverage', title: 'Azure coverage' },
  { source: 'docs/how-it-works.md', page: 'How-it-works', title: 'How it works' },
  { source: 'docs/graph-format.md', page: 'Graph-format', title: 'Graph format' },
  { source: 'docs/inventory-format.md', page: 'Inventory-format', title: 'Inventory format' },
  { source: 'docs/troubleshooting.md', page: 'Troubleshooting', title: 'Troubleshooting' },
  { source: 'docs/icons.md', page: 'Icons', title: 'Provider icons' },
  { source: 'docs/development.md', page: 'Development', title: 'Develop and test' },
  { source: 'docs/roadmap.md', page: 'Roadmap', title: 'Roadmap' },
  { source: 'docs/comparison.md', page: 'Comparison', title: 'How SpartanAtlas compares' },
  { source: 'docs/acceptance-checklist.md', page: 'Acceptance-checklist', title: 'Acceptance checklist' },
];

const GENERATED = '<!-- Generated from the SpartanAtlas repository by scripts/build-wiki.mjs. Edit the source file, not this page. -->';

/**
 * Rewrite relative Markdown links in a file at `sourcePath` (repository-relative):
 * links to published docs become wiki links, and other repository files become
 * links to the file on main. Absolute URLs and in-page anchors are unchanged.
 */
export function rewriteLinks(markdown, sourcePath) {
  const byPath = new Map(PAGES.map((p) => [p.source, p.page]));
  return markdown.replace(/(!?\[[^\]]*\])\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (whole, text, target, title) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return whole;
    const [path, anchor = ''] = target.split(/(?=#)/);
    const repoPath = posix.normalize(posix.join(posix.dirname(sourcePath), path)).replace(/^\.\//, '');
    if (repoPath.startsWith('..')) return whole;
    const page = byPath.get(repoPath);
    if (page) return `${text}(${page}${anchor}${title})`;
    const kind = text.startsWith('!') ? 'raw' : 'blob';
    return `${text}(${REPO}/${kind}/main/${repoPath}${anchor}${title})`;
  });
}

export function sourceFooter(sourcePath) {
  return `\n\n---\n\n${GENERATED}\nSource: [\`${sourcePath}\`](${REPO}/blob/main/${sourcePath}). Changes to this page are made in the repository.\n`;
}

export function buildPages() {
  const files = new Map();
  for (const { source, page } of PAGES) {
    const md = readFileSync(join(ROOT, source), 'utf8').trimEnd();
    files.set(`${page}.md`, rewriteLinks(md, source) + sourceFooter(source));
  }
  const list = PAGES.map((p) => `- [${p.title}](${p.page})`).join('\n');
  files.set('Home.md', `# SpartanAtlas

**Discover. Visualize. Understand.** SpartanAtlas reads an inventory of your cloud resources, records the field behind every connection, and draws an interactive diagram you open locally.

Start with the [README](${REPO}#readme): it covers installing and a quick start on Linux, macOS and Windows.

## Documentation

${list}

## Get help

- Report a problem: [Issues](${REPO}/issues/new/choose)
- Request an enhancement or ask a question: [Discussions](${REPO}/discussions)
- Report a security problem privately: [Security policy](${REPO}/security/policy)
`);
  files.set('_Sidebar.md', `**[Home](Home)**\n\n${list}\n\n[Repository](${REPO})\n`);
  files.set('_Footer.md', `${GENERATED}\nThis wiki is generated from [\`docs/\`](${REPO}/tree/main/docs). SpartanAtlas by The Vibe Spartan, [PolyForm Shield 1.0.0](${REPO}/blob/main/LICENSE).\n`);
  return files;
}

/** Replace the wiki's Markdown pages with freshly built ones. Keeps .git and non-Markdown files. */
export function writeWiki(dir) {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.md')) rmSync(join(dir, name));
  }
  const files = buildPages();
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  return [...files.keys()];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    process.stderr.write('Usage: node scripts/build-wiki.mjs <wiki-checkout-dir>\n');
    process.exit(2);
  }
  const names = writeWiki(resolve(dir));
  process.stdout.write(`Wrote ${names.length} wiki pages: ${names.join(', ')}\n`);
}
