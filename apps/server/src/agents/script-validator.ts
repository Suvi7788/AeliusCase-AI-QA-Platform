import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { ScriptValidationIssue, ScriptValidationReport } from '@aqa/shared';
import type { FrameworkCatalog } from '../regression/catalog.js';
import { GENERATED_MARKER } from '../regression/framework.js';

/**
 * Static validation of a generated spec before it may be promoted into the regression framework.
 * Errors block promotion; warnings are shown to the reviewer.
 */

const ALLOWED_PACKAGES = new Set(['@playwright/test', '@faker-js/faker']);
const FORBIDDEN_PACKAGES = /^(node:)?(fs|fs\/promises|child_process|http|https|net|tls|dgram|os|cluster|worker_threads|vm|process)$/;
const ALLOWED_DIRS = ['pages/', 'config/', 'data/', 'tests/utils/', 'tests/fixtures/', 'tests/caseTypes/'];

const lineOf = (code: string, index: number) => code.slice(0, index).split('\n').length;

export function validateScript(input: {
  code: string;
  targetRelPath: string;
  repoRoot: string | null;
  catalog: FrameworkCatalog | null;
  expectedTestCaseIds: number[];
}): ScriptValidationReport {
  const { code } = input;
  const issues: ScriptValidationIssue[] = [];
  const add = (level: 'error' | 'warning', rule: string, message: string, index?: number) =>
    issues.push({ level, rule, message, ...(index !== undefined ? { line: lineOf(code, index) } : {}) });

  // 1. Syntax (compiled as a CommonJS module body; nothing is executed).
  try {
    new vm.Script(`(function (exports, require, module, __filename, __dirname) {\n${code}\n})`, { filename: input.targetRelPath });
  } catch (err) {
    add('error', 'syntax', `JavaScript syntax error: ${(err as Error).message}`);
  }

  if (!code.includes(GENERATED_MARKER)) add('error', 'marker', 'The generation marker header is missing.');
  if (/^\s*import\s.+from\s/m.test(code) || /\bexport\s+(default|const|function)\b/.test(code)) add('error', 'module-system', 'The framework is CommonJS: use require(), not import/export.');
  if (!/require\(\s*['"]@playwright\/test['"]\s*\)/.test(code)) add('error', 'playwright-import', "The spec must require('@playwright/test').");

  // 2. Requires: only Playwright/faker and existing framework modules in allowed folders.
  const targetDir = path.posix.dirname(input.targetRelPath);
  const requires = [...code.matchAll(/require\(\s*(['"`])([^'"`]+)\1\s*\)/g)];
  const varToClass = new Map<string, string>();
  const importedClasses = new Map<string, string>(); // class name -> repo file
  for (const m of requires) {
    const spec = m[2]!;
    if (spec.startsWith('.')) {
      const repoRel = path.posix.normalize(path.posix.join(targetDir, spec));
      if (repoRel.startsWith('..') || !ALLOWED_DIRS.some((d) => repoRel.startsWith(d))) {
        add('error', 'require-scope', `require('${spec}') resolves to ${repoRel}, outside ${ALLOWED_DIRS.join(', ')}.`, m.index);
        continue;
      }
      if (input.repoRoot) {
        const candidates = [repoRel, `${repoRel}.js`, `${repoRel}.json`, `${repoRel}/index.js`].map((r) => path.join(input.repoRoot!, r));
        if (!candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile())) add('error', 'require-missing', `require('${spec}') does not exist in the regression framework (${repoRel}).`, m.index);
      }
      const decl = code.slice(Math.max(0, code.lastIndexOf('\n', m.index!)), m.index).match(/(?:const|let|var)\s+(\{[^}]*\}|\w+)\s*=\s*$/);
      const file = repoRel.endsWith('.js') ? repoRel : `${repoRel}.js`;
      if (decl) {
        const names = decl[1]!.startsWith('{') ? decl[1]!.slice(1, -1).split(',').map((s) => s.split(':').pop()!.trim()).filter(Boolean) : [decl[1]!];
        for (const n of names) importedClasses.set(n, file);
      }
    } else if (FORBIDDEN_PACKAGES.test(spec)) add('error', 'require-forbidden', `require('${spec}') is not allowed in generated tests.`, m.index);
    else if (!ALLOWED_PACKAGES.has(spec)) add('warning', 'require-package', `require('${spec}') is not a package the framework is known to use.`, m.index);
  }

  // 3. Page-object methods must exist.
  if (input.catalog) {
    const methodsByFile = new Map(input.catalog.pageObjects.map((p) => [p.file, new Set(p.methods.map((x) => x.split('(')[0]!))]));
    const base = methodsByFile.get('pages/BasePage.js') ?? new Set<string>();
    // Only plain `const x = new Cls(...);` declarations: `new Cls(page).prop` gives x the type of prop, not Cls.
    for (const m of code.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*new\s+(\w+)\s*\(([^()]*|[^()]*\([^()]*\)[^()]*)\)\s*(;|\n)/g)) varToClass.set(m[1]!, m[2]!);
    for (const [v, cls] of varToClass) {
      const file = importedClasses.get(cls);
      const methods = file ? methodsByFile.get(file) : undefined;
      if (!methods) continue;
      // (?<![.\w]) skips property chains such as other.${v}.method(): only calls on the variable itself are checked.
      for (const call of code.matchAll(new RegExp(`(?<![.\\w])${v}\\.(\\w+)\\s*\\(`, 'g'))) {
        const name = call[1]!;
        if (!methods.has(name) && !base.has(name)) add('error', 'unknown-method', `${cls}.${name}() does not exist in ${file}.`, call.index);
      }
    }
  }

  // 4. Safety and conventions.
  const rules: [RegExp, 'error' | 'warning', string, string][] = [
    [/\btest\.only\s*\(|\bdescribe\.only\s*\(/, 'error', 'only', 'test.only / describe.only must not be committed.'],
    [/\.goto\(\s*['"`]https?:\/\//, 'error', 'absolute-url', 'Absolute URLs are not allowed: use relative paths (baseURL comes from the environment).'],
    [/process\.env\b/, 'error', 'env-access', 'Generated tests must not read environment variables.'],
    [/TEST_PASSWORD|TEST_USERNAME|password\s*[:=]\s*['"`][^'"`]+['"`]/i, 'error', 'credentials', 'Credentials must never appear in tests; authentication is done by global setup.'],
    [/storageState|\.login\s*\(|LoginPage/, 'error', 'authentication', 'Do not log in or touch storageState: the framework global setup authenticates.'],
    [/waitForTimeout\s*\(/, 'warning', 'fixed-wait', 'page.waitForTimeout() makes tests slow and flaky; wait for a condition instead.'],
    [/\btest\.fixme\s*\(|\btest\.skip\s*\(/, 'warning', 'incomplete', 'The script contains test.fixme/test.skip: those tests will not run.'],
    [/\/\/\s*TODO/, 'warning', 'todo', 'The script contains TODOs (steps not automated).'],
    [/request\.(delete|put|post)\s*\(|method:\s*['"`]DELETE/i, 'warning', 'api-write', 'Direct API writes/deletes: confirm they only affect records this test created.'],
    [/\bdeleteCase\s*\(|\.deleteAll\w*\s*\(|\btruncate\w*\s*\(|\bdrop(Table|Database)\s*\(/i, 'warning', 'destructive', 'Potentially destructive operation: confirm it only affects test-owned data.'],
    [/locator\(\s*['"`](\/\/|xpath=)[^'"`]{60,}/, 'warning', 'brittle-locator', 'Long XPath locator: prefer page-object methods or role/label locators.'],
  ];
  for (const [re, level, rule, message] of rules) {
    const m = re.exec(code);
    if (m) add(level, rule, message, m.index);
  }
  if (!/\bexpect\s*\(|\.(verify|expect)\w*\s*\(/.test(code)) add('warning', 'assertions', 'No assertions found (expect() or page-object verify/expect methods).');

  // 5. Traceability: every approved test case must be annotated exactly once.
  for (const id of input.expectedTestCaseIds) {
    const re = new RegExp(`type:\\s*['"\`]aqa-test-case['"\`]\\s*,\\s*description:\\s*['"\`]${id}['"\`]`, 'g');
    const n = [...code.matchAll(re)].length;
    if (n === 0) add('error', 'traceability', `Test case AQA-${id} has no test with annotation { type: 'aqa-test-case', description: '${id}' }.`);
    else if (n > 1) add('warning', 'traceability', `Test case AQA-${id} is annotated on ${n} tests.`);
  }

  return {
    ok: !issues.some((i) => i.level === 'error'),
    checkedAt: new Date().toISOString(),
    issues,
    listedTests: null,
    listNote: null,
  };
}
