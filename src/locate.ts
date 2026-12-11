import * as path from 'node:path';
import { toLocal, type Roots } from './paths';
import type { RawTestCase, TestCaseResult } from './parsers/types';

/** What placing test cases needs to know about local files. */
export interface FileLookup {
  roots: Roots;
  /** Known test files, relative to the local root with `/` (from the tests glob). */
  testFiles: readonly string[];
  exists(file: string): boolean;
  read(file: string): string | undefined;
}

/** Places each case in a local file and on a line, with whatever the report and the files tell. */
export function placeCases(cases: readonly RawTestCase[], lookup: FileLookup): TestCaseResult[] {
  return cases.map(({ fileHints, ...c }) => {
    const file = resolveFile(fileHints, lookup);
    if (!file) return { ...c };
    const text = lookup.read(file);
    const found = text === undefined ? undefined : findName(text, c.name);
    return {
      ...c,
      file,
      line: pickLine(c.line, found),
      failureLine: c.message && text !== undefined ? findFailureLine(c.message, file, lookup.roots) : undefined,
    };
  });
}

/**
 * The report's line, unless the name is found next to it: reports differ in what they point at (pytest's `line` is
 * 0-based, for one), and the name is where the test is written.
 */
function pickLine(reported: number | undefined, found: number | undefined): number | undefined {
  if (reported === undefined) return found;
  if (found !== undefined && Math.abs(found - reported) <= 1) return found;
  return reported;
}

/**
 * The first hint that is a file: a path (absolute in the container, or relative to it) that exists, or a dotted name
 * (`tests.test_api.TestUsers`, `spec.models.user_spec`) whose leading parts are a known test file without its
 * extension.
 */
export function resolveFile(hints: readonly string[], lookup: FileLookup): string | undefined {
  for (const hint of hints) {
    if (hint.includes('/') || hint.includes('\\')) {
      const file = toLocal(hint.replace(/\\/g, '/'), lookup.roots);
      if (lookup.exists(file)) return file;
    }
  }
  const byStem = new Map(lookup.testFiles.map((f) => [f.replace(/\.[^./]+$/, ''), f]));
  for (const hint of hints) {
    if (!hint.includes('.') || hint.includes('/')) continue;
    const parts = hint.split('.');
    for (let n = parts.length; n > 0; n--) {
      const hit = byStem.get(parts.slice(0, n).join('/'));
      if (hit) return path.join(lookup.roots.local, ...hit.split('/'));
    }
  }
  return undefined;
}

/**
 * The line where a test is defined, found by its name: the full name, then shorter and shorter endings of it
 * (`add > adds two numbers` is written as `adds two numbers`). Endings shorter than 8 characters are not tried.
 */
export function findName(text: string, name: string): number | undefined {
  const words = name.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const ending = words.slice(i).join(' ');
    if (ending.length < 8) break;
    const at = text.indexOf(ending);
    if (at >= 0) return text.slice(0, at).split('\n').length;
  }
  return undefined;
}

/** The first `file:line` of the test file in a failure message (its stack trace or location). */
export function findFailureLine(message: string, file: string, roots: Roots): number | undefined {
  const relative = path.relative(roots.local, file).split(path.sep).join('/');
  const names = [`${roots.remote.replace(/\/$/, '')}/${relative}`, `./${relative}`, relative];
  for (const name of names) {
    const re = new RegExp(`(?:^|[^\\w./-])${escape(name)}:(\\d+)`);
    const m = re.exec(message);
    if (m) return Number.parseInt(m[1], 10);
  }
  return undefined;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
