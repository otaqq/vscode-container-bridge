import { spawn } from 'node:child_process';

export interface RunOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  cancelled: boolean;
}

/**
 * Runs a shell command line in its own process group. On abort, stdin is closed first (the guard in the container
 * stops the command when it sees that), and the group is killed if it is still there a little later.
 */
export function runShell(
  commandLine: string,
  cwd: string,
  options: { signal?: AbortSignal; onStdout?: (text: string) => void; onStderr?: (text: string) => void } = {},
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', commandLine], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    let cancelled = false;
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      stdout += d;
      options.onStdout?.(d);
    });
    child.stderr.on('data', (d: string) => {
      stderr += d;
      options.onStderr?.(d);
    });
    child.stdin.on('error', () => undefined);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', abort);
      resolve({ code, stdout, stderr, cancelled });
    };
    const abort = () => {
      cancelled = true;
      child.stdin.end();
      setTimeout(() => {
        if (settled || child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill('SIGTERM');
        }
      }, 3000).unref();
    };

    child.on('error', (e) => {
      stderr += String(e);
      finish(null);
    });
    child.on('close', (code) => finish(code));
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort, { once: true });
  });
}
