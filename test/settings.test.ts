import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toLocal, toRelative } from '../src/paths';
import { resolveChecks } from '../src/settings';

const targets = { app: { exec: 'docker compose exec -T app', localRoot: 'backend', remoteRoot: '/app' } };

describe('resolveChecks', () => {
  it('resolves a check with its target', () => {
    const { checks, problems } = resolveChecks(targets, [{ id: 'tests', kind: 'junit', target: 'app', run: 'pytest --junitxml=${reportFile}' }]);
    expect(problems).toEqual([]);
    expect(checks[0].targetSetting.remoteRoot).toBe('/app');
  });

  it('reports what is wrong and keeps the rest', () => {
    const { checks, problems } = resolveChecks(targets, [
      { kind: 'junit', target: 'app', run: 'x' },
      { id: 'a', kind: 'rspec', target: 'app', run: 'x' },
      { id: 'b', kind: 'junit', target: 'web', run: 'x' },
      { id: 'c', kind: 'junit', target: 'app' },
      { id: 'd', kind: 'regex', target: 'app', run: 'x' },
      { id: 'e', kind: 'regex', target: 'app', run: 'x', pattern: { regexp: '(' , file: 1 } },
      { id: 'f', kind: 'regex', target: 'app', run: 'x', pattern: [{ regexp: '^(.*)$', message: 1 }] },
      { id: 'g', kind: 'sarif', target: 'app', run: 'x', severity: 'fatal' },
      { id: 'h', kind: 'sarif', target: 'app', onSave: { run: 'x' } },
      { id: 'h', kind: 'junit', target: 'app', run: 'x' },
    ]);
    expect(checks.map((c) => c.id)).toEqual(['h']);
    expect(problems.map((p) => p.replace(/: Invalid regular expression.*/, ': invalid'))).toEqual([
      'check #1: "id" is required',
      'check a: "kind" must be one of junit, sarif, regex',
      'check b: target "web" is not in containerChecks.targets',
      'check c: "run" or "onSave.run" is required',
      'check d: kind "regex" needs "pattern"',
      'check e: pattern (: invalid',
      'check f: the pattern needs a "file" group',
      'check g: "severity" must be one of error, warning, info, hint',
      'check h: the id is used twice',
    ]);
  });

  it('accepts missing settings', () => {
    expect(resolveChecks(undefined, undefined)).toEqual({ checks: [], problems: [] });
  });
});

describe('paths', () => {
  const roots = { local: path.join('/work', 'backend'), remote: '/app' };

  it('maps container paths to local paths', () => {
    expect(toLocal('/app/spec/a_spec.rb', roots)).toBe(path.join(roots.local, 'spec', 'a_spec.rb'));
    expect(toLocal('./spec/a_spec.rb', roots)).toBe(path.join(roots.local, 'spec', 'a_spec.rb'));
    expect(toLocal('spec/a_spec.rb', roots)).toBe(path.join(roots.local, 'spec', 'a_spec.rb'));
    expect(toLocal('/usr/lib/x.rb', roots)).toBe('/usr/lib/x.rb');
  });

  it('gives paths relative to the local root', () => {
    expect(toRelative(path.join(roots.local, 'app', 'a.rb'), roots.local)).toBe('app/a.rb');
    expect(toRelative(path.join('/work', 'other', 'a.rb'), roots.local)).toBeUndefined();
    expect(toRelative(roots.local, roots.local)).toBeUndefined();
  });
});
