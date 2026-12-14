import type { PatternLine } from './parsers/regex';
import type { Severity } from './parsers/types';

export type Kind = 'junit' | 'sarif' | 'regex';
export const KINDS: readonly Kind[] = ['junit', 'sarif', 'regex'];
const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info', 'hint'];
export type Stream = 'teamcity';
export const STREAMS: readonly Stream[] = ['teamcity'];

export interface Target {
  exec: string;
  localRoot: string;
  remoteRoot: string;
  /** More folders that are in both places: `local` relative to the workspace folder, `remote` absolute. */
  pathMaps?: { local: string; remote: string }[];
}

export interface CheckSetting {
  id: string;
  kind: Kind;
  target: string;
  tests?: string;
  run?: string;
  onSave?: { files?: string; run?: string };
  pattern?: PatternLine | PatternLine[];
  severity?: Severity;
  /** Test runs started outside (a git hook): their local log, and their JUnit reports in the container. */
  results?: ResultsSetting;
  /** The format of results that the command's output and the results log give as each test finishes. */
  stream?: Stream;
}

export interface ResultsSetting {
  /** Glob of the local log, relative to the workspace folder. */
  log: string;
  /** Glob of the reports in the container: absolute, or relative to the target's remoteRoot. */
  report: string;
}

/** A check with its target, ready to run. */
export interface ResolvedCheck extends CheckSetting {
  targetSetting: Target;
}

export interface LanguageServerSetting {
  id: string;
  target: string;
  run: string;
  languages: string[];
  files?: string;
  initializationOptions?: unknown;
  settings?: Record<string, unknown>;
}

/** A language server with its target, ready to start. */
export interface ResolvedLanguageServer extends LanguageServerSetting {
  targetSetting: Target;
}

/** Validates the settings; returns the usable checks and what is wrong with the others. */
export function resolveChecks(targets: unknown, checks: unknown): { checks: ResolvedCheck[]; problems: string[] } {
  const problems: string[] = [];
  const resolved: ResolvedCheck[] = [];
  const targetMap = (targets && typeof targets === 'object' ? targets : {}) as Record<string, Partial<Target>>;
  if (!Array.isArray(checks)) return { checks: resolved, problems };

  const ids = new Set<string>();
  for (const [i, raw] of checks.entries()) {
    const c = (raw ?? {}) as Partial<CheckSetting>;
    const problem = check(c, targetMap, ids);
    if (problem) {
      problems.push(`check ${typeof c.id === 'string' && c.id ? c.id : `#${i + 1}`}: ${problem}`);
      continue;
    }
    ids.add(c.id as string);
    resolved.push({ ...(c as CheckSetting), targetSetting: targetMap[c.target as string] as Target });
  }
  return { checks: resolved, problems };
}

/** Validates the language servers; returns the usable ones and what is wrong with the others. */
export function resolveLanguageServers(targets: unknown, servers: unknown): { servers: ResolvedLanguageServer[]; problems: string[] } {
  const problems: string[] = [];
  const resolved: ResolvedLanguageServer[] = [];
  const targetMap = (targets && typeof targets === 'object' ? targets : {}) as Record<string, Partial<Target>>;
  if (!Array.isArray(servers)) return { servers: resolved, problems };

  const ids = new Set<string>();
  for (const [i, raw] of servers.entries()) {
    const s = (raw ?? {}) as Partial<LanguageServerSetting>;
    const problem = checkServer(s, targetMap, ids);
    if (problem) {
      problems.push(`language server ${typeof s.id === 'string' && s.id ? s.id : `#${i + 1}`}: ${problem}`);
      continue;
    }
    ids.add(s.id as string);
    resolved.push({ ...(s as LanguageServerSetting), targetSetting: targetMap[s.target as string] as Target });
  }
  return { servers: resolved, problems };
}

function checkServer(s: Partial<LanguageServerSetting>, targets: Record<string, Partial<Target>>, ids: Set<string>): string | undefined {
  if (typeof s.id !== 'string' || !s.id) return '"id" is required';
  if (ids.has(s.id)) return 'the id is used twice';
  const targetProblem = checkTarget(s.target, targets);
  if (targetProblem) return targetProblem;
  if (typeof s.run !== 'string' || !s.run) return '"run" is required';
  if (!Array.isArray(s.languages) || s.languages.length === 0 || !s.languages.every((l) => typeof l === 'string' && l)) {
    return '"languages" must be a list of language ids';
  }
  if (s.files !== undefined && (typeof s.files !== 'string' || !s.files)) return '"files" must be a glob';
  if (s.settings !== undefined && !isObject(s.settings)) return '"settings" must be an object';
  return undefined;
}

/**
 * The answer to a server's workspace/configuration item: the part of `settings` under `section` (dots go down a
 * level, and a key written with dots is also found), all of them without a section, or null.
 */
export function settingsSection(settings: Record<string, unknown> | undefined, section: string | undefined): unknown {
  if (!section) return settings ?? null;
  let value: unknown = settings;
  const parts = section.split('.');
  for (let i = 0; i < parts.length; ) {
    if (!isObject(value)) return null;
    // The longest key that matches, so that "eslint.run" is found as one key too
    let j = parts.length;
    while (j > i && !Object.hasOwn(value, parts.slice(i, j).join('.'))) j--;
    if (j === i) return null;
    value = value[parts.slice(i, j).join('.')];
    i = j;
  }
  return value ?? null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkTarget(name: string | undefined, targets: Record<string, Partial<Target>>): string | undefined {
  const t = name ? targets[name] : undefined;
  if (!t) return `target "${name ?? ''}" is not in containerBridge.targets`;
  if (typeof t.exec !== 'string' || typeof t.localRoot !== 'string' || typeof t.remoteRoot !== 'string') {
    return `target "${name}" needs "exec", "localRoot" and "remoteRoot"`;
  }
  if (t.pathMaps !== undefined) {
    const maps: unknown = t.pathMaps;
    if (!Array.isArray(maps) || !maps.every((m) => isObject(m) && typeof m.local === 'string' && typeof m.remote === 'string')) {
      return `target "${name}": "pathMaps" must be a list of { "local", "remote" }`;
    }
    if (!maps.every((m) => (m.remote as string).startsWith('/'))) {
      return `target "${name}": "pathMaps" must be a list of { "local", "remote" }, with "remote" an absolute path`;
    }
  }
  return undefined;
}

function check(c: Partial<CheckSetting>, targets: Record<string, Partial<Target>>, ids: Set<string>): string | undefined {
  if (typeof c.id !== 'string' || !c.id) return '"id" is required';
  if (ids.has(c.id)) return 'the id is used twice';
  if (!c.kind || !KINDS.includes(c.kind)) return `"kind" must be one of ${KINDS.join(', ')}`;
  const targetProblem = checkTarget(c.target, targets);
  if (targetProblem) return targetProblem;
  if (c.results !== undefined) {
    if (c.kind !== 'junit') return '"results" is only for kind "junit"';
    const r: unknown = c.results;
    if (!isObject(r) || typeof r.log !== 'string' || !r.log || typeof r.report !== 'string' || !r.report) {
      return '"results" needs "log" and "report" globs';
    }
  }
  if (c.stream !== undefined) {
    if (c.kind !== 'junit') return '"stream" is only for kind "junit"';
    if (!STREAMS.includes(c.stream)) return `"stream" must be one of ${STREAMS.join(', ')}`;
  }
  if (!c.run && !c.onSave?.run && !c.results) return '"run", "onSave.run" or "results" is required';
  if (c.severity !== undefined && !SEVERITIES.includes(c.severity)) return `"severity" must be one of ${SEVERITIES.join(', ')}`;
  if (c.kind === 'regex') {
    const lines = Array.isArray(c.pattern) ? c.pattern : c.pattern ? [c.pattern] : [];
    if (lines.length === 0) return 'kind "regex" needs "pattern"';
    for (const p of lines) {
      if (typeof p?.regexp !== 'string') return 'every pattern needs "regexp"';
      try {
        new RegExp(p.regexp);
      } catch (e) {
        return `pattern ${p.regexp}: ${(e as Error).message}`;
      }
    }
    if (!lines.some((p) => p.file !== undefined)) return 'the pattern needs a "file" group';
  }
  return undefined;
}
