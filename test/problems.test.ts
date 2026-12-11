import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractJson } from '../src/parsers/json';
import { parseRegex, severityOf } from '../src/parsers/regex';
import { parseSarif } from '../src/parsers/sarif';

const roots = { local: path.join('/work', 'project'), remote: '/app' };
const local = (rel: string) => path.join(roots.local, ...rel.split('/'));

describe('extractJson', () => {
  it('finds the object between other output', () => {
    expect(extractJson('running a.rb\n{"a":1}\ndone')).toEqual({ a: 1 });
  });

  it('reads an object followed by text on the same line', () => {
    expect(extractJson('{"a":{"b":"}"}}report written\n')).toEqual({ a: { b: '}' } });
  });

  it('ignores braces inside other lines', () => {
    expect(extractJson('warning: {not json}\n{"ok":true}')).toEqual({ ok: true });
  });

  it('returns undefined without JSON', () => {
    expect(extractJson('error: no such container')).toBeUndefined();
  });
});

describe('parseSarif', () => {
  it('reads results with container paths, base URIs, levels and regions', () => {
    const problems = parseSarif(readFileSync(path.join(__dirname, 'fixtures', 'sarif.json'), 'utf8'), roots);
    expect(problems).toEqual([
      {
        file: local('src/a b.ts'),
        line: 2,
        column: 9,
        endLine: 2,
        endColumn: 10,
        severity: 'error',
        message: "'x' is assigned a value but never used.",
        code: 'no-unused-vars',
      },
      { file: local('pkg/mod.py'), line: 10, severity: 'warning', message: 'Line too long', code: 'E501' },
      { file: local('lib/x.lua'), severity: 'info', message: 'Consider this', code: 'style' },
    ]);
  });

  it('returns undefined without a SARIF log', () => {
    expect(parseSarif('{"examples":[]}', roots)).toBeUndefined();
  });
});

describe('parseRegex', () => {
  it('reads one line per problem (tsc)', () => {
    const out = "src/a.tsx(13,3): error TS2588: Cannot assign to 't' because it is a constant.\nFound 1 error.";
    const problems = parseRegex(
      out,
      { regexp: '^(.+?)\\((\\d+),(\\d+)\\): (error|warning) (TS\\d+): (.*)$', file: 1, line: 2, column: 3, severity: 4, code: 5, message: 6 },
      'error',
      roots,
    );
    expect(problems).toEqual([
      { file: local('src/a.tsx'), line: 13, column: 3, severity: 'error', code: 'TS2588', message: "Cannot assign to 't' because it is a constant." },
    ]);
  });

  it('maps container paths and letter severities, with a default for unknown ones (rubocop)', () => {
    const out = '/app/app/models/a.rb:2:9: C: Layout/SpaceInsideParens: Space inside parentheses detected.\n/app/app/models/a.rb:3:1: E: Lint/Syntax: unexpected end';
    const problems = parseRegex(out, { regexp: '^(.+?):(\\d+):(\\d+): ([A-Z]): (.*)$', file: 1, line: 2, column: 3, severity: 4, message: 5 }, 'warning', roots);
    expect(problems.map((p) => [p.file, p.line, p.severity])).toEqual([
      [local('app/models/a.rb'), 2, 'warning'],
      [local('app/models/a.rb'), 3, 'error'],
    ]);
  });

  it('reads a file line followed by looping problem lines (ESLint stylish), and strips colors', () => {
    const out = [
      '',
      '/app/src/a.ts',
      "  2:9  warning  'x' is assigned a value but never used  no-unused-vars",
      '  5:1  \u001b[31merror\u001b[39m    Unexpected var                         no-var',
      '',
      '/app/src/b.ts',
      '  1:1  error  Missing semicolon  semi',
      '',
      '✖ 3 problems (2 errors, 1 warning)',
    ].join('\n');
    const problems = parseRegex(
      out,
      [
        { regexp: '^(/\\S+)$', file: 1 },
        { regexp: '^\\s+(\\d+):(\\d+)\\s+(error|warning)\\s+(.*?)\\s{2,}(\\S+)$', line: 1, column: 2, severity: 3, message: 4, code: 5, loop: true },
      ],
      'error',
      roots,
    );
    expect(problems.map((p) => [p.file, p.line, p.column, p.severity, p.code])).toEqual([
      [local('src/a.ts'), 2, 9, 'warning', 'no-unused-vars'],
      [local('src/a.ts'), 5, 1, 'error', 'no-var'],
      [local('src/b.ts'), 1, 1, 'error', 'semi'],
    ]);
  });

  it('reads file names alone as problems for the whole file (gofmt -l, prettier --check)', () => {
    const problems = parseRegex('[warn] src/a.ts\n[warn] Code style issues found in the above file.', { regexp: '^\\[warn\\] (\\S+\\.\\w+)$', file: 1 }, 'warning', roots);
    expect(problems).toEqual([{ file: local('src/a.ts'), severity: 'warning', message: 'problem' }]);
  });
});

describe('severityOf', () => {
  it('understands words and first letters', () => {
    expect(['error', 'E', 'fatal', 'Warning', 'w', 'note', 'I', 'hint', 'C', undefined].map((s) => severityOf(s, 'warning'))).toEqual([
      'error',
      'error',
      'error',
      'warning',
      'warning',
      'info',
      'info',
      'hint',
      'warning',
      'warning',
    ]);
  });
});
