/**
 * Finds the JSON report in a command's output: the last JSON object that starts a line and parses. Tools print other
 * text around it; vitest prints "JSON report written to ..." right after the object, on the same line.
 */
export function extractJson(output: string): unknown {
  let found: unknown;
  let from = 0;
  while (from < output.length) {
    const start = output.indexOf('{', from);
    if (start < 0) break;
    const lineStart = output.lastIndexOf('\n', start - 1) + 1;
    const end = output.slice(lineStart, start).trim() === '' ? objectEnd(output, start) : -1;
    if (end > 0) {
      try {
        found = JSON.parse(output.slice(start, end));
        from = end;
        continue;
      } catch {
        // not JSON after all
      }
    }
    from = start + 1;
  }
  return found;
}

/** The index after the `}` that closes the object opened at `start`, or -1. */
function objectEnd(s: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}
