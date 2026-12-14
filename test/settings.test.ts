import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toLocal, toRelative, toRemote } from '../src/paths';
import { resolveChecks, resolveLanguageServers, settingsSection } from '../src/settings';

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
      'check b: target "web" is not in containerBridge.targets',
      'check c: "run", "onSave.run" or "results" is required',
      'check d: kind "regex" needs "pattern"',
      'check e: pattern (: invalid',
      'check f: the pattern needs a "file" group',
      'check g: "severity" must be one of error, warning, info, hint',
      'check h: the id is used twice',
    ]);
  });

  it('accepts results on a test check, also without a command', () => {
    const results = { log: 'tmp/test-results/rspec.log', report: '/tmp/test-results/rspec*.xml' };
    const { checks, problems } = resolveChecks(targets, [
      { id: 'a', kind: 'junit', target: 'app', results },
      { id: 'b', kind: 'sarif', target: 'app', run: 'x', results },
      { id: 'c', kind: 'junit', target: 'app', results: { log: 'x.log' } },
      { id: 'd', kind: 'junit', target: 'app', results: 'x.log' },
    ]);
    expect(checks.map((c) => c.id)).toEqual(['a']);
    expect(checks[0].results).toEqual(results);
    expect(problems).toEqual([
      'check b: "results" is only for kind "junit"',
      'check c: "results" needs "log" and "report" globs',
      'check d: "results" needs "log" and "report" globs',
    ]);
  });

  it('accepts stream "teamcity" on a test check', () => {
    const { checks, problems } = resolveChecks(targets, [
      { id: 'a', kind: 'junit', target: 'app', run: 'x', stream: 'teamcity' },
      { id: 'b', kind: 'sarif', target: 'app', run: 'x', stream: 'teamcity' },
      { id: 'c', kind: 'junit', target: 'app', run: 'x', stream: 'tap' },
    ]);
    expect(checks.map((c) => [c.id, c.stream])).toEqual([['a', 'teamcity']]);
    expect(problems).toEqual(['check b: "stream" is only for kind "junit"', 'check c: "stream" must be one of teamcity']);
  });

  it('accepts missing settings', () => {
    expect(resolveChecks(undefined, undefined)).toEqual({ checks: [], problems: [] });
  });

  it('checks the path maps of the target', () => {
    const withMaps = {
      ok: { ...targets.app, pathMaps: [{ local: 'vendor/bundle', remote: '/usr/local/bundle' }] },
      notArray: { ...targets.app, pathMaps: { local: 'a', remote: '/a' } },
      relative: { ...targets.app, pathMaps: [{ local: 'a', remote: 'a' }] },
    };
    const { checks, problems } = resolveChecks(withMaps, [
      { id: 'a', kind: 'sarif', target: 'ok', run: 'x' },
      { id: 'b', kind: 'sarif', target: 'notArray', run: 'x' },
      { id: 'c', kind: 'sarif', target: 'relative', run: 'x' },
    ]);
    expect(checks.map((c) => c.id)).toEqual(['a']);
    expect(problems).toEqual([
      'check b: target "notArray": "pathMaps" must be a list of { "local", "remote" }',
      'check c: target "relative": "pathMaps" must be a list of { "local", "remote" }, with "remote" an absolute path',
    ]);
  });
});

describe('resolveLanguageServers', () => {
  it('resolves a language server with its target', () => {
    const { servers, problems } = resolveLanguageServers(targets, [
      { id: 'ruby-lsp', target: 'app', run: 'bundle exec ruby-lsp', languages: ['ruby', 'erb'], files: '**/*.{rb,erb}', settings: { a: 1 } },
    ]);
    expect(problems).toEqual([]);
    expect(servers[0]).toMatchObject({ id: 'ruby-lsp', languages: ['ruby', 'erb'], settings: { a: 1 } });
    expect(servers[0].targetSetting.remoteRoot).toBe('/app');
  });

  it('reports what is wrong and keeps the rest', () => {
    const { servers, problems } = resolveLanguageServers(targets, [
      { target: 'app', run: 'x', languages: ['ruby'] },
      { id: 'a', target: 'web', run: 'x', languages: ['ruby'] },
      { id: 'b', target: 'app', languages: ['ruby'] },
      { id: 'c', target: 'app', run: 'x' },
      { id: 'd', target: 'app', run: 'x', languages: ['ruby', 1] },
      { id: 'e', target: 'app', run: 'x', languages: ['ruby'], files: 1 },
      { id: 'f', target: 'app', run: 'x', languages: ['ruby'], settings: [] },
      { id: 'g', target: 'app', run: 'x', languages: ['ruby'] },
      { id: 'g', target: 'app', run: 'x', languages: ['ruby'] },
    ]);
    expect(servers.map((s) => s.id)).toEqual(['g']);
    expect(problems).toEqual([
      'language server #1: "id" is required',
      'language server a: target "web" is not in containerBridge.targets',
      'language server b: "run" is required',
      'language server c: "languages" must be a list of language ids',
      'language server d: "languages" must be a list of language ids',
      'language server e: "files" must be a glob',
      'language server f: "settings" must be an object',
      'language server g: the id is used twice',
    ]);
  });

  it('accepts missing settings', () => {
    expect(resolveLanguageServers(undefined, undefined)).toEqual({ servers: [], problems: [] });
  });
});

describe('settingsSection', () => {
  const settings = { rubyLsp: { formatter: 'rubocop', linters: ['rubocop'] }, 'eslint.run': 'onSave' };

  it('gives the whole settings without a section', () => {
    expect(settingsSection(settings, undefined)).toEqual(settings);
  });

  it('follows the dots of the section', () => {
    expect(settingsSection(settings, 'rubyLsp')).toEqual(settings.rubyLsp);
    expect(settingsSection(settings, 'rubyLsp.formatter')).toBe('rubocop');
  });

  it('takes a key with dots as it is written', () => {
    expect(settingsSection(settings, 'eslint.run')).toBe('onSave');
  });

  it('gives null for what is not there', () => {
    expect(settingsSection(settings, 'gopls')).toBeNull();
    expect(settingsSection(settings, 'rubyLsp.formatter.x')).toBeNull();
    expect(settingsSection(undefined, 'gopls')).toBeNull();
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

  describe('with path maps', () => {
    const mapped = {
      ...roots,
      pathMaps: [
        { local: path.join('/work', 'backend', 'vendor', 'bundle'), remote: '/usr/local/bundle' },
        { local: path.join('/work', 'gems'), remote: '/app/vendor/gems' },
      ],
    };

    it('maps container paths through the map that matches longest', () => {
      expect(toLocal('/usr/local/bundle/gems/rails/a.rb', mapped)).toBe(path.join('/work', 'backend', 'vendor', 'bundle', 'gems', 'rails', 'a.rb'));
      expect(toLocal('/app/vendor/gems/x.rb', mapped)).toBe(path.join('/work', 'gems', 'x.rb'));
      expect(toLocal('/app/app/a.rb', mapped)).toBe(path.join(roots.local, 'app', 'a.rb'));
      expect(toLocal('/usr/local/bundler', mapped)).toBe('/usr/local/bundler');
    });

    it('maps local paths to container paths through the map that matches longest', () => {
      expect(toRemote(path.join('/work', 'backend', 'vendor', 'bundle', 'gems', 'a.rb'), mapped)).toBe('/usr/local/bundle/gems/a.rb');
      expect(toRemote(path.join('/work', 'gems', 'x.rb'), mapped)).toBe('/app/vendor/gems/x.rb');
      expect(toRemote(path.join(roots.local, 'app', 'a.rb'), mapped)).toBe('/app/app/a.rb');
      expect(toRemote(roots.local, mapped)).toBe('/app');
      expect(toRemote(path.join('/work', 'other', 'a.rb'), mapped)).toBeUndefined();
    });
  });

  it('gives paths relative to the local root', () => {
    expect(toRelative(path.join(roots.local, 'app', 'a.rb'), roots.local)).toBe('app/a.rb');
    expect(toRelative(path.join('/work', 'other', 'a.rb'), roots.local)).toBeUndefined();
    expect(toRelative(roots.local, roots.local)).toBeUndefined();
  });
});
