import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findFailureLine, findName, placeCases, resolveFile, type FileLookup } from '../src/locate';
import { parseJunit } from '../src/parsers/junit';
import { parseXml } from '../src/parsers/xml';

const fixture = (name: string) => readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const roots = { local: path.join('/work', 'project'), remote: '/app' };
const local = (rel: string) => path.join(roots.local, ...rel.split('/'));

/** Files that exist in a fake project. */
function lookup(files: Record<string, string>, testFiles = Object.keys(files)): FileLookup {
  const byPath = new Map(Object.entries(files).map(([rel, text]) => [local(rel), text]));
  return { roots, testFiles, exists: (f) => byPath.has(f), read: (f) => byPath.get(f) };
}

describe('parseXml', () => {
  it('reads elements, attributes, text, entities and CDATA, and skips output around the document', () => {
    const root = parseXml('noise <before>\n<?xml version="1.0"?><!-- c --><a x="1 &amp; 2" y=\'&lt;\'>t&#xA;<b/><c><![CDATA[<raw>]]></c></a> after');
    expect(root?.name).toBe('a');
    expect(root?.attributes).toEqual({ x: '1 & 2', y: '<' });
    expect(root?.text).toBe('t\n');
    expect(root?.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(root?.children[1].text).toBe('<raw>');
  });

  it('returns undefined without XML', () => {
    expect(parseXml('no report')).toBeUndefined();
  });
});

describe('parseJunit', () => {
  it('reads vitest: passed, failed and skipped, with the file as class name', () => {
    const cases = parseJunit(fixture('junit-vitest.xml'));
    expect(cases?.map((c) => [c.name, c.status])).toEqual([
      ['add > adds two numbers', 'passed'],
      ['add > fails on purpose', 'failed'],
      ['add > is skipped', 'skipped'],
    ]);
    expect(cases?.[1].fileHints[0]).toBe('src/zz/__tests__/calculator.test.ts');
    expect(cases?.[1].message).toContain('calculator.test.ts:9:19');
  });

  it('reads nested suites, file and line attributes, errors and skip messages', () => {
    const x1 = parseJunit(fixture('junit-pytest-xunit1.xml'));
    expect(x1?.map((c) => [c.name, c.status, c.line, c.fileHints[0]])).toEqual([
      ['test_adds', 'passed', 3, 'tests/test_calc.py'],
      ['test_fails', 'failed', 7, 'tests/test_calc.py'],
    ]);
    const x2 = parseJunit(fixture('junit-pytest-xunit2.xml'));
    expect(x2?.map((c) => c.status)).toEqual(['passed', 'skipped', 'errored']);
    expect(x2?.[1].message).toBe('not yet');
    expect(x2?.[2].message).toContain("fixture 'db' not found");
  });

  it('gives each case an id unique within the report', () => {
    const cases = parseJunit(fixture('junit-rspec.xml')) ?? [];
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('keeps cases with the same name apart, the first with its plain id', () => {
    const xml = [
      '<testsuites><testsuite name="a.test.ts">',
      '<testcase classname="a.test.ts" name="same"/>',
      '<testcase classname="a.test.ts" name="same"><failure message="boom"/></testcase>',
      '<testcase classname="a.test.ts" name="other"/>',
      '</testsuite></testsuites>',
    ].join('');
    const cases = parseJunit(xml) ?? [];
    expect(new Set(cases.map((c) => c.id)).size).toBe(3);
    expect(cases[0].id).toBe(['a.test.ts', 'a.test.ts', 'same'].join('\u001f'));
    expect(cases.map((c) => c.status)).toEqual(['passed', 'failed', 'passed']);
  });

  it('makes ids without NUL, which VS Code refuses in a test item id', () => {
    const xml = '<testsuite name="s"><testcase classname="c" name="n"/><testcase classname="c" name="n"/></testsuite>';
    const cases = parseJunit(xml) ?? [];
    expect(cases).toHaveLength(2);
    for (const c of cases) expect(c.id).not.toContain('\u0000');
  });

  it('returns undefined for other XML or none', () => {
    expect(parseJunit('<html></html>')).toBeUndefined();
    expect(parseJunit('')).toBeUndefined();
  });
});

describe('resolveFile', () => {
  const l = lookup({ 'spec/calculator_spec.rb': '', 'tests/test_calc.py': '', 'src/a.test.ts': '' });

  it('takes a path that exists, relative or in the container', () => {
    expect(resolveFile(['./spec/calculator_spec.rb'], l)).toBe(local('spec/calculator_spec.rb'));
    expect(resolveFile(['/app/src/a.test.ts'], l)).toBe(local('src/a.test.ts'));
  });

  it('takes a dotted name whose leading parts are a test file', () => {
    expect(resolveFile(['tests.test_calc.TestCalc'], l)).toBe(local('tests/test_calc.py'));
    expect(resolveFile(['spec.calculator_spec'], l)).toBe(local('spec/calculator_spec.rb'));
  });

  it('gives up on names that are not files', () => {
    expect(resolveFile(['example.com/calc', 'TestAdd'], l)).toBeUndefined();
  });
});

describe('placeCases', () => {
  it('places rspec_junit_formatter cases by the name in the file, and the failure by the backtrace', () => {
    const spec = [
      "RSpec.describe 'Calculator' do",
      "  describe '#add' do",
      '    it "adds two numbers" do',
      '      expect(1 + 1).to eq 2',
      '    end',
      '',
      "    it 'fails on purpose' do",
      '      expect(1 + 1).to eq 3',
      '    end',
      '  end',
    ].join('\n');
    const cases = placeCases(parseJunit(fixture('junit-rspec.xml')) ?? [], lookup({ 'spec/calculator_spec.rb': spec }));
    expect(cases.map((c) => [c.file, c.line, c.failureLine])).toEqual([
      [local('spec/calculator_spec.rb'), 3, undefined],
      [local('spec/calculator_spec.rb'), 7, 10],
      [local('spec/calculator_spec.rb'), undefined, undefined],
    ]);
  });

  it('corrects a reported line by one when the name is next to it (pytest lines are 0-based)', () => {
    const py = ['import pytest', '', '', 'def test_adds():', '    assert 1 + 1 == 2', '', '', 'def test_fails():', '    assert 1 + 1 == 3'].join('\n');
    const cases = placeCases(parseJunit(fixture('junit-pytest-xunit1.xml')) ?? [], lookup({ 'tests/test_calc.py': py }));
    expect(cases.map((c) => [c.line, c.failureLine])).toEqual([
      [4, undefined],
      [8, 9],
    ]);
  });

  it('leaves cases without a file where they are', () => {
    const cases = placeCases(parseJunit(fixture('junit-go.xml')) ?? [], lookup({ 'calc_test.go': '' }));
    expect(cases.map((c) => [c.name, c.file, c.status])).toEqual([
      ['TestAdd', undefined, 'passed'],
      ['TestSub', undefined, 'failed'],
    ]);
  });
});

describe('findName', () => {
  it('finds the name or its ending, not short endings', () => {
    const text = "describe('add', () => {\n  it('adds two numbers', () => {});\n});";
    expect(findName(text, 'add > adds two numbers')).toBe(2);
    expect(findName(text, 'x > add')).toBeUndefined();
  });
});

describe('findFailureLine', () => {
  it('finds the test file in the message, relative or in the container, not other files', () => {
    const file = local('src/a.test.ts');
    expect(findFailureLine(' ❯ src/a.test.ts:9:19', file, roots)).toBe(9);
    expect(findFailureLine('at /app/src/a.test.ts:12:3', file, roots)).toBe(12);
    expect(findFailureLine('at /app/src/other/src/a.test.ts:5', file, roots)).toBeUndefined();
  });
});
