import fs from 'node:fs';
import path from 'node:path';

/**
 * Read-only inspection of the AeliusCase Regression Automation Framework. Builds a catalogue of what already
 * exists (page objects and their methods, setup utilities, case-type profiles, routes, data files, existing
 * spec titles) so the AI agents reuse it instead of inventing navigation, authentication or locators.
 *
 * Static parsing only: no repository code is executed by this module.
 */

export interface PageObjectInfo {
  file: string; // relative to repo root, forward slashes
  classes: string[];
  exportStyle: 'named' | 'default' | 'unknown';
  methods: string[];
}

export interface UtilityInfo {
  file: string;
  exports: string[];
  summary: string;
}

export interface SpecInfo {
  file: string;
  describes: string[];
  tests: { title: string; tags: string[] }[];
}

export interface CaseTypeProfileInfo {
  key: string;
  label: string;
  tag: string;
}

export interface FrameworkCatalog {
  root: string;
  generatedAt: string;
  moduleSystem: 'commonjs' | 'esm';
  playwrightVersion: string | null;
  pageObjects: PageObjectInfo[];
  utilities: UtilityInfo[];
  specs: SpecInfo[];
  caseTypeProfiles: CaseTypeProfileInfo[];
  routes: string[];
  dataFiles: { file: string; keys: string[] }[];
  modules: string[];
  environments: string[];
  /** Code files under config/ (e.g. caseListOptions.js, routes.js). Never .env or credentials. */
  configFiles: string[];
  conventions: string[];
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'test-results', 'playwright-report', 'blob-report', 'ai-analysis']);

export function walk(dir: string, filter: (f: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) walk(full, filter, out);
    } else if (filter(full)) out.push(full);
  }
  return out;
}

const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join('/');

export function parsePageObject(source: string): Omit<PageObjectInfo, 'file'> {
  const classes = [...source.matchAll(/^\s*class\s+([A-Z][A-Za-z0-9_]*)/gm)].map((m) => m[1]!);
  let exportStyle: PageObjectInfo['exportStyle'] = 'unknown';
  if (/module\.exports\s*=\s*\{/.test(source)) exportStyle = 'named';
  else if (/module\.exports\s*=\s*[A-Z]/.test(source)) exportStyle = 'default';
  const methods = new Set<string>();
  for (const m of source.matchAll(/^\s{2,8}(?:async\s+)?([a-zA-Z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/gm)) {
    const name = m[1]!;
    if (['constructor', 'if', 'for', 'while', 'switch', 'catch', 'function', 'return'].includes(name)) continue;
    methods.add(`${name}(${m[2]!.replace(/\s+/g, ' ').trim()})`);
  }
  return { classes, exportStyle, methods: [...methods] };
}

export function parseUtility(source: string): Omit<UtilityInfo, 'file'> {
  const exp = source.match(/module\.exports\s*=\s*\{([^}]*)\}/);
  const exports = exp ? exp[1]!.split(',').map((s) => s.split(':')[0]!.trim()).filter(Boolean) : [];
  const comments = [...source.matchAll(/^\s*(?:\/\/|\*)\s?(.+)$/gm)].map((m) => m[1]!.trim()).filter((c) => c.length > 20);
  return { exports, summary: comments.slice(0, 2).join(' ').slice(0, 300) };
}

const tagsOf = (title: string) => [...title.matchAll(/@([\w-]+)/g)].map((m) => `@${m[1]}`);

export function parseSpec(source: string): Omit<SpecInfo, 'file'> {
  const str = String.raw`(['"\x60])((?:\\.|(?!\1).)*)\1`;
  const describes = [...source.matchAll(new RegExp(String.raw`test\.describe(?:\.\w+)?\(\s*` + str, 'g'))].map((m) => m[2]!);
  const tests = [...source.matchAll(new RegExp(String.raw`(?<![.\w])test(?:\.(?:only|skip|fixme|fail))?\(\s*` + str, 'g'))].map((m) => ({
    title: m[2]!,
    tags: tagsOf(m[2]!),
  }));
  return { describes, tests };
}

function readCaseTypeProfiles(root: string): CaseTypeProfileInfo[] {
  const file = path.join(root, 'config', 'caseTypeProfiles.js');
  if (!fs.existsSync(file)) return [];
  const src = fs.readFileSync(file, 'utf8');
  const out: CaseTypeProfileInfo[] = [];
  for (const m of src.matchAll(/^\s{4}(\w+):\s*\{([\s\S]*?)^\s{4}\}/gm)) {
    const body = m[2]!;
    const label = body.match(/label:\s*'([^']+)'/)?.[1];
    const tag = body.match(/tag:\s*'([^']+)'/)?.[1];
    if (label) out.push({ key: m[1]!, label, tag: tag ?? m[1]! });
  }
  return out;
}

function readRoutes(root: string): string[] {
  const file = path.join(root, 'config', 'routes.js');
  if (!fs.existsSync(file)) return [];
  return [...fs.readFileSync(file, 'utf8').matchAll(/^\s+(\w+):/gm)].map((m) => m[1]!);
}

function readDataFiles(root: string): { file: string; keys: string[] }[] {
  const dir = path.join(root, 'data');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      let keys: string[] = [];
      try {
        const json = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        keys = json && typeof json === 'object' && !Array.isArray(json) ? Object.keys(json).slice(0, 40) : [];
      } catch {
        /* unreadable data file: keys unknown */
      }
      return { file: `data/${f}`, keys };
    });
}

/** Functional modules inferred from the test folder layout and page object names. */
function inferModules(specs: SpecInfo[], pages: PageObjectInfo[]): string[] {
  const mods = new Set<string>();
  for (const s of specs) {
    const parts = s.file.split('/').slice(1, -1); // drop "tests" and file name
    if (parts.length) mods.add(parts.join('/'));
  }
  for (const p of pages) {
    const parts = p.file.split('/');
    if (parts.length > 2) mods.add(`pages/${parts[1]}`);
  }
  return [...mods].sort();
}

export function buildCatalog(root: string): FrameworkCatalog {
  const pkgFile = path.join(root, 'package.json');
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')) : {};
  let playwrightVersion: string | null = null;
  try {
    playwrightVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@playwright', 'test', 'package.json'), 'utf8')).version;
  } catch {
    playwrightVersion = pkg.devDependencies?.['@playwright/test'] ?? pkg.dependencies?.['@playwright/test'] ?? null;
  }

  const pageObjects = walk(path.join(root, 'pages'), (f) => /\.(js|ts)$/.test(f)).map((f) => ({
    file: rel(root, f),
    ...parsePageObject(fs.readFileSync(f, 'utf8')),
  }));
  const utilities = walk(path.join(root, 'tests', 'utils'), (f) => /\.(js|ts)$/.test(f)).map((f) => ({
    file: rel(root, f),
    ...parseUtility(fs.readFileSync(f, 'utf8')),
  }));
  const specs = walk(path.join(root, 'tests'), (f) => /\.spec\.(js|ts)$/.test(f)).map((f) => ({
    file: rel(root, f),
    ...parseSpec(fs.readFileSync(f, 'utf8')),
  }));
  const environments = fs.existsSync(root)
    ? fs
        .readdirSync(root)
        .map((f) => f.match(/^\.env\.([a-z0-9_-]+)$/i)?.[1])
        .filter((e): e is string => Boolean(e) && e !== 'example')
    : [];

  return {
    root,
    generatedAt: new Date().toISOString(),
    moduleSystem: pkg.type === 'module' ? 'esm' : 'commonjs',
    playwrightVersion,
    pageObjects,
    utilities,
    specs,
    caseTypeProfiles: readCaseTypeProfiles(root),
    routes: readRoutes(root),
    dataFiles: readDataFiles(root),
    modules: inferModules(specs, pageObjects),
    environments,
    configFiles: walk(path.join(root, 'config'), (f) => /\.(js|ts|cjs|mjs)$/.test(f)).map((f) => rel(root, f)),
    conventions: [
      'CommonJS: const { test, expect } = require("@playwright/test"); page objects are required with relative paths.',
      'Authentication is handled by tests/setup/global-setup.js and storageState.<ENV>.json: specs never log in themselves.',
      'Specs start from page.goto("/dashboard") (baseURL from .env.<ENV>) and open the dedicated automation case with new Menu(page).searchForCase(<data>.caseNo).',
      'Case numbers are logical (e.g. AE00147, AUTOMATION-PI) and resolved per environment by config/testCase.js.',
      'Records a test creates are uniquely labelled and removed afterwards with the tracker utilities in tests/utils (e.g. noteTracker()).',
      'Tests run serially (workers: 1) on shared automation cases; never delete or modify records the test did not create.',
      'Case-type specific tests use config/caseTypeProfiles.js profiles and prefix titles with [<profile.tag>].',
    ],
  };
}

/** Picks the existing specs most relevant to a text (used as style/reuse examples for script generation). */
export function relevantSpecs(catalog: FrameworkCatalog, text: string, limit = 2): SpecInfo[] {
  const words = new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const scored = catalog.specs.map((s) => {
    const hay = `${s.file} ${s.describes.join(' ')} ${s.tests.map((t) => t.title).join(' ')}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score++;
    return { s, score };
  });
  return scored.sort((a, b) => b.score - a.score).filter((x) => x.score > 0).slice(0, limit).map((x) => x.s);
}

/** Compact text rendering of the catalogue for AI prompts. */
export function catalogForPrompt(c: FrameworkCatalog, opts: { includeMethods?: boolean; maxSpecs?: number } = {}): string {
  const lines: string[] = [];
  lines.push(`Module system: ${c.moduleSystem}; Playwright ${c.playwrightVersion ?? 'unknown'}; environments: ${c.environments.join(', ') || 'none found'}`);
  lines.push('Conventions:');
  for (const conv of c.conventions) lines.push(`- ${conv}`);
  lines.push('Case-type profiles (config/caseTypeProfiles.js): ' + c.caseTypeProfiles.map((p) => `${p.key} = ${p.label} [${p.tag}]`).join('; '));
  lines.push('Routes (config/routes.js): ' + c.routes.join(', '));
  lines.push('Functional modules (from tests/ and pages/ layout): ' + c.modules.join(', '));
  lines.push('Page objects:');
  for (const p of c.pageObjects) {
    const exportHint = p.exportStyle === 'named' ? `const { ${p.classes.join(', ')} } = require` : p.exportStyle === 'default' ? `const ${p.classes[0]} = require` : 'require';
    lines.push(`- ${p.file} (${exportHint})${opts.includeMethods ? `: ${p.methods.join(', ')}` : ''}`);
  }
  lines.push('Test utilities (tests/utils):');
  for (const u of c.utilities) lines.push(`- ${u.file}: exports ${u.exports.join(', ') || '?'}${u.summary ? ` — ${u.summary}` : ''}`);
  lines.push('Test data files (data/, keys only): ' + c.dataFiles.map((d) => `${d.file} {${d.keys.join(', ')}}`).join('; '));
  const specs = c.specs.slice(0, opts.maxSpecs ?? 400);
  lines.push(`Existing automated specs (${c.specs.length}):`);
  for (const s of specs) lines.push(`- ${s.file}: ${s.tests.map((t) => t.title).join(' | ')}`);
  return lines.join('\n');
}
