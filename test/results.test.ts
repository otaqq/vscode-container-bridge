import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportsScript, splitReports, staticFolders } from '../src/results';

const NONCE = 'abc123';

describe('reportsScript and splitReports', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'container-bridge-results-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (glob: string, since: number) => execFileSync('sh', ['-c', reportsScript(glob, since, NONCE)], { cwd: dir, encoding: 'utf8' });

  it('prints every matching report written since the given time, and splits them again', () => {
    mkdirSync(path.join(dir, 'out dir'));
    writeFileSync(path.join(dir, 'out dir/rspec1.xml'), '<testsuites>1</testsuites>');
    writeFileSync(path.join(dir, 'out dir/rspec2.xml'), '<testsuites>2</testsuites>\n');
    writeFileSync(path.join(dir, 'out dir/other.txt'), 'no');
    const old = path.join(dir, 'out dir/rspec0.xml');
    writeFileSync(old, '<testsuites>old</testsuites>');
    utimesSync(old, 1000, 1000);

    const reports = splitReports(run('out dir/rspec*.xml', 2000), NONCE);
    expect(reports).toEqual([
      { file: 'out dir/rspec1.xml', content: '<testsuites>1</testsuites>' },
      { file: 'out dir/rspec2.xml', content: '<testsuites>2</testsuites>\n' },
    ]);
  });

  it('takes an absolute glob', () => {
    writeFileSync(path.join(dir, 'r.xml'), '<x/>');
    expect(splitReports(run(path.join(dir, '*.xml'), 0), NONCE)).toEqual([{ file: path.join(dir, 'r.xml'), content: '<x/>' }]);
  });

  it('prints nothing when no report matches', () => {
    expect(run('none/*.xml', 0)).toBe('');
    expect(splitReports('', NONCE)).toEqual([]);
  });

  it('does not run what the glob contains', () => {
    writeFileSync(path.join(dir, 'a.xml'), '<x/>');
    expect(splitReports(run("*.xml'; touch pwned; '", 0), NONCE)).toEqual([]);
    expect(() => execFileSync('test', ['-e', path.join(dir, 'pwned')])).toThrow();
  });
});

describe('staticFolders', () => {
  it('lists the folders before the first wildcard', () => {
    expect(staticFolders('tmp/test-results/*.log')).toEqual(['tmp', 'tmp/test-results']);
    expect(staticFolders('tmp/*/spec.log')).toEqual(['tmp']);
    expect(staticFolders('**/spec.log')).toEqual([]);
    expect(staticFolders('spec.log')).toEqual([]);
  });
});
