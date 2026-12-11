import { describe, expect, it } from 'vitest';
import { runShell } from '../src/runner';

describe('runShell', () => {
  it('returns the output and the exit code', async () => {
    const o = await runShell('echo out; echo err >&2; exit 2', process.cwd());
    expect(o).toEqual({ code: 2, stdout: 'out\n', stderr: 'err\n', cancelled: false });
  });

  it('closes stdin on abort, and stops what ignores it', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const done = runShell('trap "" HUP; cat >/dev/null; sleep 30', process.cwd(), { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const o = await done;
    expect(o.cancelled).toBe(true);
    expect(Date.now() - started).toBeLessThan(6000);
  });
});
