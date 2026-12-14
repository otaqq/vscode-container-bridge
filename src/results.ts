import { shellQuote } from './command';

function marker(nonce: string, end = false): string {
  return `----- vscode-container-bridge ${end ? 'end' : 'report'} ${nonce} -----`;
}

/**
 * The script that prints, in the container, every report matching the glob that was written at or after `since`
 * (seconds since the epoch), each between marker lines. The glob is expanded by the shell but never run as code.
 */
export function reportsScript(glob: string, since: number, nonce: string): string {
  return [
    `g=${shellQuote(glob)}`,
    // Split only on newlines, so that a glob with spaces stays one pattern; the expansion of $g still globs
    `IFS='\n'`,
    'for f in $g; do',
    '  [ -f "$f" ] || continue',
    '  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null || echo 0)',
    `  [ "$m" -ge ${Math.floor(since)} ] || continue`,
    `  printf '%s %s\\n' ${shellQuote(marker(nonce))} "$f"`,
    '  cat "$f"',
    `  printf '\\n%s\\n' ${shellQuote(marker(nonce, true))}`,
    'done',
  ].join('\n');
}

/** The reports printed by `reportsScript`. */
export function splitReports(stdout: string, nonce: string): { file: string; content: string }[] {
  const start = `${marker(nonce)} `;
  const end = `\n${marker(nonce, true)}\n`;
  const reports: { file: string; content: string }[] = [];
  let at = stdout.indexOf(start);
  while (at >= 0) {
    const lineEnd = stdout.indexOf('\n', at);
    const stop = lineEnd < 0 ? -1 : stdout.indexOf(end, lineEnd);
    if (stop < 0) break;
    reports.push({ file: stdout.slice(at + start.length, lineEnd), content: stdout.slice(lineEnd + 1, stop) });
    at = stdout.indexOf(start, stop + end.length);
  }
  return reports;
}

/** The folders of a glob before its first wildcard: `tmp/test-results/*.log` → `tmp`, `tmp/test-results`. */
export function staticFolders(glob: string): string[] {
  const parts = glob.split('/').slice(0, -1);
  const folders: string[] = [];
  for (let i = 0; i < parts.length && !/[*?[{]/.test(parts[i]); i++) folders.push(parts.slice(0, i + 1).join('/'));
  return folders;
}
