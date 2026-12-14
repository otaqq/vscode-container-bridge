import { describe, expect, it } from 'vitest';
import { TeamcityStream, parseServiceMessage } from '../src/parsers/teamcity';

describe('parseServiceMessage', () => {
  it('reads a message with attributes, and undoes the escapes', () => {
    expect(parseServiceMessage("##teamcity[testFailed name='a |'b|' |[c|]' message='x|ny|r|||u00e9' flowId='1']")).toEqual({
      name: 'testFailed',
      attributes: { name: "a 'b' [c]", message: 'x\ny\r|é', flowId: '1' },
    });
  });

  it('allows spaces around "=" (rspec-teamcity writes them)', () => {
    expect(parseServiceMessage("##teamcity[testStarted name = 'x y' locationHint = 'file:///app/a_spec.rb:3']")).toEqual({
      name: 'testStarted',
      attributes: { name: 'x y', locationHint: 'file:///app/a_spec.rb:3' },
    });
  });

  it('finds the message after other text on the line', () => {
    expect(parseServiceMessage("12:00 ##teamcity[testFinished name='a']")?.name).toBe('testFinished');
  });

  it('returns undefined for other lines and broken messages', () => {
    expect(parseServiceMessage('plain output')).toBeUndefined();
    expect(parseServiceMessage("##teamcity[testFinished name='a")).toBeUndefined();
    expect(parseServiceMessage("##teamcity['just a value']")).toBeUndefined();
  });
});

describe('TeamcityStream', () => {
  it('gives each test when it finishes, with the file and line of its location hint', () => {
    const s = new TeamcityStream();
    expect(s.push("##teamcity[testSuiteStarted name = 'Calc' locationHint = 'file:///app/spec/calc_spec.rb:1']\n")).toEqual([]);
    expect(s.push("##teamcity[testStarted name = 'Calc adds' locationHint = 'file:///app/spec/calc_spec.rb:2']\n")).toEqual([]);
    const cases = s.push("##teamcity[testFinished name = 'Calc adds' duration = '1797223710120']\n");
    expect(cases).toEqual([
      {
        id: expect.any(String),
        name: 'Calc adds',
        fileHints: ['/app/spec/calc_spec.rb', 'Calc'],
        line: 2,
        status: 'passed',
        durationMs: undefined,
        message: undefined,
      },
    ]);
  });

  it('keeps a line cut between two pushes until it ends', () => {
    const s = new TeamcityStream();
    s.push("##teamcity[testStarted name='a']\n##teamcity[testFin");
    expect(s.push("ished name='a' duration='12']\r\n")).toMatchObject([{ name: 'a', status: 'passed', durationMs: 12 }]);
  });

  it('marks a failed test, with its message and details', () => {
    const s = new TeamcityStream();
    const cases = s.push(
      [
        "##teamcity[testStarted name='b' locationHint='file:///app/spec/b_spec.rb:5']",
        "##teamcity[testFailed name='b' message='expected 2|n got 1' details='/app/spec/b_spec.rb:6:in |'block|'']",
        "##teamcity[testFinished name='b']",
        '',
      ].join('\n'),
    );
    expect(cases).toMatchObject([{ name: 'b', status: 'failed', line: 5, message: "expected 2\n got 1\n\n/app/spec/b_spec.rb:6:in 'block'" }]);
  });

  it('marks an ignored test, with or without a start', () => {
    const s = new TeamcityStream();
    const ignoredInside = s.push("##teamcity[testStarted name='c']\n##teamcity[testIgnored name='c' message='pending']\n##teamcity[testFinished name='c']\n");
    expect(ignoredInside).toMatchObject([{ name: 'c', status: 'skipped', message: 'pending' }]);
    expect(s.push("##teamcity[testIgnored name='d']\n")).toMatchObject([{ name: 'd', status: 'skipped' }]);
  });

  it('takes the file from the flow id and the suites when there is no location hint (vitest)', () => {
    const s = new TeamcityStream();
    const cases = s.push(
      [
        "##teamcity[testSuiteStarted flowId='/app/src/add.test.ts' name='src/add.test.ts']",
        "##teamcity[testSuiteStarted flowId='/app/src/add.test.ts' name='add']",
        "##teamcity[testStarted flowId='/app/src/add.test.ts' name='adds two numbers']",
        "##teamcity[testFinished flowId='/app/src/add.test.ts' duration='2.5' name='adds two numbers']",
        '',
      ].join('\n'),
    );
    expect(cases).toMatchObject([{ name: 'adds two numbers', fileHints: ['/app/src/add.test.ts', 'src/add.test.ts', 'add'], line: undefined, durationMs: 2.5 }]);
  });

  it('pairs the messages of tests that run at the same time by their flow ids', () => {
    const s = new TeamcityStream();
    const cases = s.push(
      [
        "##teamcity[testStarted flowId='1' name='same' locationHint='file:///app/a_spec.rb:1']",
        "##teamcity[testStarted flowId='2' name='same' locationHint='file:///app/b_spec.rb:9']",
        "##teamcity[testFailed flowId='2' name='same' message='no']",
        "##teamcity[testFinished flowId='2' name='same']",
        "##teamcity[testFinished flowId='1' name='same']",
        '',
      ].join('\n'),
    );
    expect(cases).toMatchObject([
      { fileHints: ['/app/b_spec.rb'], line: 9, status: 'failed' },
      { fileHints: ['/app/a_spec.rb'], line: 1, status: 'passed' },
    ]);
    expect(cases[0].id).not.toBe(cases[1].id);
  });

  it('gives a test that ran again in the same stream the same id', () => {
    const s = new TeamcityStream();
    const first = s.push("##teamcity[testStarted name='e']\n##teamcity[testFinished name='e']\n");
    const second = s.push("##teamcity[testStarted name='e']\n##teamcity[testFinished name='e']\n");
    expect(second[0].id).toBe(first[0].id);
  });

  it('leaves location hints that are not files out of the hints', () => {
    const s = new TeamcityStream();
    const cases = s.push("##teamcity[testStarted name='f' locationHint='python<tests>://tests.test_api.TestUsers.test_f']\n##teamcity[testFinished name='f']\n");
    expect(cases).toMatchObject([{ fileHints: [], line: undefined }]);
  });

  it('ignores other output and other messages, and still gives a test that finished without a start', () => {
    const s = new TeamcityStream();
    expect(s.push("plain\n##teamcity[testCount count='3']\n##teamcity[testStdOut name='g' out='x']\n")).toEqual([]);
    expect(s.push("##teamcity[testFinished name='never started']\n")).toMatchObject([{ name: 'never started', status: 'passed' }]);
  });
});
