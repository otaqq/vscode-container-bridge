import { toLocal, type Roots } from '../paths';
import type { Problem, Severity } from './types';

/** One line of a pattern, as in VS Code's problem matchers: group numbers of the parts. */
export interface PatternLine {
  regexp: string;
  file?: number;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  severity?: number;
  message?: number;
  code?: number;
  /** Only on the last line: it repeats, one problem per matching line. */
  loop?: boolean;
}

type Fields = Partial<Record<'file' | 'line' | 'column' | 'endLine' | 'endColumn' | 'severity' | 'message' | 'code', string>>;
const FIELDS = ['file', 'line', 'column', 'endLine', 'endColumn', 'severity', 'message', 'code'] as const;

/**
 * Reads problems from text with a pattern of one or more lines. With several lines, each must match the next line of
 * output; the parts collected along the way make one problem when the last line matches (and one per line while a
 * looping last line keeps matching).
 */
export function parseRegex(output: string, pattern: PatternLine | PatternLine[], defaultSeverity: Severity, roots: Roots): Problem[] {
  const lines = (Array.isArray(pattern) ? pattern : [pattern]).map((p) => ({ ...p, re: new RegExp(p.regexp) }));
  const problems: Problem[] = [];
  const text = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/);
  let step = 0;
  let fields: Fields = {};

  for (const raw of text) {
    let handled = false;
    while (!handled) {
      const p = lines[step];
      const m = p.re.exec(raw);
      if (m) {
        const collected = { ...fields, ...pick(p, m) };
        if (step === lines.length - 1) {
          const problem = toProblem(collected, defaultSeverity, roots);
          if (problem) problems.push(problem);
          if (!p.loop) {
            step = 0;
            fields = {};
          }
        } else {
          fields = collected;
          step++;
        }
        handled = true;
      } else if (step > 0) {
        step = 0;
        fields = {};
      } else {
        handled = true;
      }
    }
  }
  return problems;
}

function pick(p: PatternLine, m: RegExpExecArray): Fields {
  const out: Fields = {};
  for (const f of FIELDS) {
    const group = p[f];
    if (group !== undefined && m[group] !== undefined) out[f] = m[group];
  }
  return out;
}

function toProblem(f: Fields, defaultSeverity: Severity, roots: Roots): Problem | undefined {
  if (!f.file) return undefined;
  return {
    file: toLocal(f.file.trim(), roots),
    line: num(f.line),
    column: num(f.column),
    endLine: num(f.endLine),
    endColumn: num(f.endColumn),
    severity: severityOf(f.severity, defaultSeverity),
    message: f.message?.trim() || 'problem',
    code: f.code,
  };
}

function num(s: string | undefined): number | undefined {
  const n = Number.parseInt(s ?? '', 10);
  return Number.isFinite(n) ? n : undefined;
}

/** error / warning / info / note / hint, or their first letter (E, W, I, N, H); F (fatal) is an error. */
export function severityOf(s: string | undefined, fallback: Severity): Severity {
  const v = (s ?? '').trim().toLowerCase();
  if (v === 'e' || v === 'f' || v.startsWith('err') || v.startsWith('fatal')) return 'error';
  if (v === 'w' || v.startsWith('warn')) return 'warning';
  if (v === 'i' || v === 'n' || v.startsWith('info') || v.startsWith('note')) return 'info';
  if (v === 'h' || v.startsWith('hint')) return 'hint';
  return fallback;
}
