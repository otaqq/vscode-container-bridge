/** Quotes a string for a POSIX shell. */
export function shellQuote(s: string): string {
  if (s !== '' && /^[A-Za-z0-9_/.,:=@%+-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Replaces `${files}` with the quoted files and `${reportFile}` with the report path. */
export function expandCommand(command: string, files: readonly string[], reportFile?: string): string {
  return command
    .replace(/\$\{files\}/g, files.map(shellQuote).join(' '))
    .replace(/\$\{reportFile\}/g, reportFile ? shellQuote(reportFile) : '');
}

export function usesFiles(command: string): boolean {
  return command.includes('${files}');
}

export function usesReportFile(command: string): boolean {
  return command.includes('${reportFile}');
}

/** Printed between the command's output and the report file's content. */
export function reportMarker(nonce: string): string {
  return `----- vscode-container-checks report ${nonce} -----`;
}

/**
 * The script run in the container: the command in the remote root, then, when the command writes a report file, the
 * file's content after a marker line (and the file is removed, also when the run is stopped). The exit code is the
 * command's.
 */
export function containerScript(remoteRoot: string, command: string, report?: { file: string; nonce: string }): string {
  const cd = `cd ${shellQuote(remoteRoot)} || exit 1`;
  if (!report) return `${cd}\n${command}`;
  const f = shellQuote(report.file);
  return [
    cd,
    `trap 'rm -f ${f.replace(/'/g, `'\\''`)}; exit 143' HUP INT TERM`,
    `(\n${command}\n)`,
    'r=$?',
    `printf '\\n%s\\n' ${shellQuote(reportMarker(report.nonce))}`,
    `cat ${f} 2>/dev/null`,
    `rm -f ${f}`,
    'exit $r',
  ].join('\n');
}

/** The report part of the output when a report file was used, else the whole output. */
export function reportOutput(stdout: string, nonce: string | undefined): string {
  if (!nonce) return stdout;
  const marker = reportMarker(nonce);
  const at = stdout.lastIndexOf(marker);
  return at < 0 ? '' : stdout.slice(at + marker.length);
}

/**
 * Runs inside the container around the script ($0). The script gets its own process group, and the group is stopped
 * when stdin closes: `kubectl exec` and `docker compose exec` leave the command running in the container when the
 * local process is stopped, and closing stdin is what reaches the container.
 * A background command's stdin is /dev/null in sh, so stdin is watched through fd 3.
 * Every helper is waited for before the guard exits: a container's first process often does not reap the orphans it
 * inherits (`npm run dev`, `bin/dev`), so whatever is left would stay as a zombie until the container restarts.
 */
export const GUARD = [
  'exec 3<&0',
  'if command -v setsid >/dev/null 2>&1; then setsid sh -c "$0" </dev/null & else sh -c "$0" </dev/null & fi',
  'p=$!',
  'cat <&3 >/dev/null 2>&1 & c=$!',
  'exec 3<&-',
  [
    "(trap 'kill $s 2>/dev/null; wait $s; exit 0' TERM",
    'while kill -0 $c 2>/dev/null; do sleep 1 & s=$!; wait $s; done',
    'kill -TERM -$p 2>/dev/null || kill -TERM $p) >/dev/null 2>&1 & w=$!',
  ].join('; '),
  'wait $p; r=$?',
  'kill $w 2>/dev/null; wait $w 2>/dev/null',
  'kill $c 2>/dev/null; wait $c 2>/dev/null',
  'exit $r',
].join('\n');

/**
 * The local shell command that runs the script inside the container reached by `exec`. `exec` is shell syntax as
 * written in the settings, so it may start with variables (`KUBECONFIG=… kubectl …`).
 */
export function buildCommandLine(exec: string, script: string): string {
  return `${exec} sh -c ${shellQuote(GUARD)} ${shellQuote(script)}`;
}
