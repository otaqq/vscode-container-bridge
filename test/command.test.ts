import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCommandLine,
  containerScript,
  expandCommand,
  GUARD,
  reportOutput,
  shellQuote,
  usesFiles,
  usesReportFile,
} from '../src/command';

describe('shellQuote', () => {
  it('leaves plain words alone', () => {
    expect(shellQuote('spec/models/user_spec.rb')).toBe('spec/models/user_spec.rb');
  });

  it('quotes spaces, brackets and quotes', () => {
    expect(shellQuote('src/app/[locale]/page.tsx')).toBe("'src/app/[locale]/page.tsx'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote('')).toBe("''");
  });
});

describe('expandCommand', () => {
  it('replaces every ${files} and ${reportFile}', () => {
    expect(expandCommand('t ${files} --out=${reportFile} && echo ${files}', ['a.rb', 'b c.rb'], '/tmp/r.xml')).toBe(
      "t a.rb 'b c.rb' --out=/tmp/r.xml && echo a.rb 'b c.rb'",
    );
  });

  it('removes ${files} when there are none', () => {
    expect(expandCommand('rspec ${files}', [])).toBe('rspec ');
  });

  it('tells which placeholders a command uses', () => {
    expect([usesFiles('a ${files}'), usesFiles('tsc'), usesReportFile('x ${reportFile}'), usesReportFile('x')]).toEqual([true, false, true, false]);
  });
});

/**
 * Runs a container script with a local sh standing in for the container, through the guard. The guard gets its own
 * process group (its pid), so what it leaves behind can be found by the group.
 */
function guarded(script: string) {
  const child = spawn('sh', ['-c', buildCommandLine('', script)], { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  const done = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { child, done, stdout: () => stdout };
}

/** The processes left in a process group. */
async function leftInGroup(pgid: number | undefined): Promise<string[]> {
  const ps = spawn('ps', ['-eo', 'pgid=,stat=,args=']);
  let out = '';
  ps.stdout.on('data', (d) => (out += d));
  await new Promise((r) => ps.on('close', r));
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.split(/\s+/)[0] === String(pgid));
}

async function exists(file: string): Promise<boolean> {
  const t = spawn('test', ['-e', file]);
  return (await new Promise((r) => t.on('close', r))) === 0;
}

describe('containerScript', () => {
  it('runs the command in the remote root', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vcc-'));
    const g = guarded(containerScript(dir, 'pwd'));
    expect(await g.done).toBe(0);
    expect(g.stdout().trim()).toBe(dir);
    g.child.stdin.end();
  });

  it('prints the report file after a marker, removes it, and keeps the exit code', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vcc-'));
    const file = path.join(dir, 'report.xml');
    const g = guarded(containerScript(dir, `echo progress; echo '<testsuite/>' > ${shellQuote(file)}; exit 1`, { file, nonce: 'n1' }));
    expect(await g.done).toBe(1);
    expect(g.stdout()).toContain('progress');
    expect(reportOutput(g.stdout(), 'n1').trim()).toBe('<testsuite/>');
    expect(reportOutput(g.stdout(), 'other')).toBe('');
    expect(reportOutput('whole', undefined)).toBe('whole');
    const left = spawn('sh', ['-c', `test -e ${shellQuote(file)} && echo yes || echo no`]);
    let exists = '';
    left.stdout.on('data', (d) => (exists += d));
    await new Promise((r) => left.on('close', r));
    expect(exists.trim()).toBe('no');
    g.child.stdin.end();
  });

  it('removes the report file when the run is stopped', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vcc-'));
    const file = path.join(dir, 'report.xml');
    const g = guarded(containerScript(dir, `echo '<testsuite/>' > ${shellQuote(file)}; sleep 30`, { file, nonce: 'n2' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(await exists(file)).toBe(true);
    g.child.stdin.end();
    await g.done;
    await new Promise((r) => setTimeout(r, 200));
    expect(await exists(file)).toBe(false);
  });
});

describe('GUARD', () => {
  it('passes the output and the exit code through, and ends with the command while stdin stays open', async () => {
    const g = guarded('echo hello; exit 3');
    const started = Date.now();
    expect(await g.done).toBe(3);
    expect(g.stdout()).toBe('hello\n');
    expect(Date.now() - started).toBeLessThan(5000);
    g.child.stdin.end();
  });

  it('stops the command and its children when stdin closes', async () => {
    const marker = `guard-test-${process.pid}-${Date.now()}`;
    const g = guarded(`sh -c 'sleep 30; echo ${marker}' & wait`);
    await new Promise((r) => setTimeout(r, 300));
    g.child.stdin.end();
    expect(await g.done).not.toBe(0);
    expect(g.stdout()).not.toContain(marker);
    const left = spawn('sh', ['-c', `ps -eo args | grep -c "[s]leep 30; echo ${marker}"`]);
    let count = '';
    left.stdout.on('data', (d) => (count += d));
    await new Promise((r) => left.on('close', r));
    expect(count.trim()).toBe('0');
  });

  it('leaves nothing behind when the command ends: its helpers are stopped and waited for', async () => {
    const g = guarded('sleep 1.5; exit 0');
    expect(await g.done).toBe(0);
    expect(await leftInGroup(g.child.pid)).toEqual([]);
    g.child.stdin.end();
  });

  it('leaves nothing behind when stdin closes', async () => {
    const g = guarded('sleep 30');
    await new Promise((r) => setTimeout(r, 1500));
    g.child.stdin.end();
    await g.done;
    expect(await leftInGroup(g.child.pid)).toEqual([]);
  });

  it('is what the command line runs', () => {
    expect(buildCommandLine('docker compose exec -T app', 'x')).toBe(`docker compose exec -T app sh -c ${shellQuote(GUARD)} x`);
  });

  it('takes exec as shell syntax, with variables in front', async () => {
    const child = spawn('sh', ['-c', buildCommandLine('VCC_TEST=from-exec', 'echo "$VCC_TEST"')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    expect(await new Promise((r) => child.on('close', r))).toBe(0);
    expect(stdout).toBe('from-exec\n');
    child.stdin.end();
  });
});
