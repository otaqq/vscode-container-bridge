import { toLocal, type Roots } from '../paths';
import { extractJson } from './json';
import type { Problem, Severity } from './types';

interface SarifLocation {
  physicalLocation?: {
    artifactLocation?: { uri?: string; uriBaseId?: string };
    region?: { startLine?: number; startColumn?: number; endLine?: number; endColumn?: number };
  };
}

interface SarifResult {
  ruleId?: string;
  level?: string;
  message?: { text?: string; markdown?: string };
  locations?: SarifLocation[];
}

interface SarifRun {
  results?: SarifResult[];
  originalUriBaseIds?: Record<string, { uri?: string }>;
}

/** Reads a SARIF 2.1.0 log. */
export function parseSarif(output: string, roots: Roots): Problem[] | undefined {
  const json = extractJson(output) as { runs?: SarifRun[] } | undefined;
  if (!json || !Array.isArray(json.runs)) return undefined;
  const problems: Problem[] = [];
  for (const run of json.runs) {
    for (const r of run.results ?? []) {
      const loc = r.locations?.[0]?.physicalLocation;
      const uri = loc?.artifactLocation?.uri;
      if (!uri) continue;
      const base = loc.artifactLocation?.uriBaseId ? run.originalUriBaseIds?.[loc.artifactLocation.uriBaseId]?.uri : undefined;
      const region = loc.region ?? {};
      problems.push({
        file: toLocal(filePath(uri, base), roots),
        line: region.startLine,
        column: region.startColumn,
        endLine: region.endLine,
        endColumn: region.endColumn,
        severity: severity(r.level),
        message: r.message?.text ?? r.message?.markdown ?? r.ruleId ?? '',
        code: r.ruleId,
      });
    }
  }
  return problems;
}

function filePath(uri: string, base: string | undefined): string {
  const full = base && !/^[a-z]+:/i.test(uri) && !uri.startsWith('/') ? `${base.replace(/\/?$/, '/')}${uri}` : uri;
  const p = full.replace(/^file:\/\//i, '');
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

/** SARIF's default level is "warning". */
function severity(level: string | undefined): Severity {
  if (level === 'error') return 'error';
  if (level === 'note') return 'info';
  if (level === 'none') return 'hint';
  return 'warning';
}
