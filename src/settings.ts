import type { PatternLine } from './parsers/regex';
import type { Severity } from './parsers/types';

export type Kind = 'junit' | 'sarif' | 'regex';
export const KINDS: readonly Kind[] = ['junit', 'sarif', 'regex'];
const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info', 'hint'];

export interface Target {
  exec: string;
  localRoot: string;
  remoteRoot: string;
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
}

/** A check with its target, ready to run. */
export interface ResolvedCheck extends CheckSetting {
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

function check(c: Partial<CheckSetting>, targets: Record<string, Partial<Target>>, ids: Set<string>): string | undefined {
  if (typeof c.id !== 'string' || !c.id) return '"id" is required';
  if (ids.has(c.id)) return 'the id is used twice';
  if (!c.kind || !KINDS.includes(c.kind)) return `"kind" must be one of ${KINDS.join(', ')}`;
  const t = c.target ? targets[c.target] : undefined;
  if (!t) return `target "${c.target ?? ''}" is not in containerChecks.targets`;
  if (typeof t.exec !== 'string' || typeof t.localRoot !== 'string' || typeof t.remoteRoot !== 'string') {
    return `target "${c.target}" needs "exec", "localRoot" and "remoteRoot"`;
  }
  if (!c.run && !c.onSave?.run) return '"run" or "onSave.run" is required';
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
