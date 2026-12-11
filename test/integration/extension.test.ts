/// <reference types="mocha" />
import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Api } from '../../src/extension';

type State = 'started' | 'passed' | 'failed' | 'errored' | 'skipped';
interface RunRecord {
  states: { label: string; state: State }[];
  ended: boolean;
}

const folder = () => (vscode.workspace.workspaceFolders as readonly vscode.WorkspaceFolder[])[0].uri.fsPath;
const file = (rel: string) => path.join(folder(), rel);

async function waitFor<T>(what: string, get: () => T | undefined | false, timeoutMs = 20000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = get();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Records what every test run reports, by wrapping the controller's createTestRun. */
function recordRuns(controller: vscode.TestController): RunRecord[] {
  const runs: RunRecord[] = [];
  const create = controller.createTestRun.bind(controller);
  controller.createTestRun = (...args) => {
    const run = create(...args);
    const record: RunRecord = { states: [], ended: false };
    runs.push(record);
    for (const state of ['started', 'passed', 'failed', 'errored', 'skipped'] as const) {
      type Report = (item: vscode.TestItem, ...rest: unknown[]) => void;
      const report = (run[state] as Report).bind(run);
      (run[state] as Report) = (item, ...rest) => {
        record.states.push({ label: item.label, state });
        report(item, ...rest);
      };
    }
    const end = run.end.bind(run);
    run.end = () => {
      record.ended = true;
      end();
    };
    return run;
  };
  return runs;
}

/**
 * Runs every test and waits for the run to end. Right after the tests are listed, VS Code may not know them yet and
 * testing.runAll then runs nothing (seen on 1.90 in CI), so it is called again until a run starts.
 */
async function runAll(runs: RunRecord[]): Promise<void> {
  const before = runs.length;
  const until = Date.now() + 20000;
  for (;;) {
    await vscode.commands.executeCommand('testing.runAll');
    if (runs.length > before) return;
    if (Date.now() > until) throw new Error('timed out waiting for a run to start');
    await new Promise((r) => setTimeout(r, 500));
  }
}

function children(item: vscode.TestItem | vscode.TestItemCollection): vscode.TestItem[] {
  const all: vscode.TestItem[] = [];
  (('children' in item ? item.children : item) as vscode.TestItemCollection).forEach((c) => all.push(c));
  return all;
}

function lastState(run: RunRecord, label: string): State | undefined {
  return run.states.filter((s) => s.label === label).at(-1)?.state;
}

describe('Container Checks', function () {
  this.timeout(60000);
  let controller: vscode.TestController;
  let runs: RunRecord[];

  before(async () => {
    const extension = vscode.extensions.all.find((e) => e.packageJSON.name === 'vscode-container-checks');
    assert.ok(extension, 'the extension is installed');
    controller = ((await extension.activate()) as Api).testController;
    runs = recordRuns(controller);
  });

  afterEach(() => {
    rmSync(file('slow.flag'), { force: true });
    rmSync(file('slow.pid'), { force: true });
  });

  it('lists the test files of each test check in the Testing panel', async () => {
    const roots = await waitFor('the test files', () => {
      const r = children(controller.items);
      return r.length === 2 && r.every((root) => root.children.size > 0) && r;
    });
    assert.deepEqual(roots.map((r) => r.label).sort(), ['slow', 'spec']);
    const spec = roots.find((r) => r.label === 'spec') as vscode.TestItem;
    assert.deepEqual(children(spec).map((c) => c.label).sort(), ['spec/a_spec.txt', 'spec/b_spec.txt']);
  });

  it('runs everything from the Testing panel and shows each test and the failures', async () => {
    await runAll(runs);
    const run = await waitFor('the run to end', () => runs[runs.length - 1].ended && runs[runs.length - 1]);
    assert.equal(lastState(run, 'adds'), 'passed');
    assert.equal(lastState(run, 'subtracts'), 'failed');
    assert.equal(lastState(run, 'works'), 'passed');
    assert.equal(lastState(run, 'waits'), 'passed');
    assert.equal(lastState(run, 'spec/a_spec.txt'), 'failed');
    assert.equal(lastState(run, 'spec/b_spec.txt'), 'passed');

    const problems = vscode.languages.getDiagnostics(vscode.Uri.file(file('spec/a_spec.txt')));
    assert.equal(problems.length, 1);
    assert.equal(problems[0].range.start.line, 1);
    assert.equal(problems[0].source, 'spec');
  });

  it('runs a check when a matching file is saved, and clears its problems when they are fixed', async () => {
    const uri = vscode.Uri.file(file('src/note.txt'));
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc);
    const setText = async (text: string) => {
      await editor.edit((e) => e.replace(new vscode.Range(0, 0, doc.lineCount, 0), text));
      await doc.save();
    };

    await setText('first\nTODO: second\n');
    const problems = await waitFor('a problem', () => {
      const d = vscode.languages.getDiagnostics(uri);
      return d.length > 0 && d;
    });
    assert.equal(problems.length, 1);
    assert.equal(problems[0].range.start.line, 1);
    assert.equal(problems[0].severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(problems[0].source, 'todo');

    await setText('clean\n');
    await waitFor('the problem to go', () => vscode.languages.getDiagnostics(uri).length === 0);
  });

  it('stops the command when the run is cancelled', async () => {
    writeFileSync(file('slow.flag'), '');
    const before = runs.length;
    // The command resolves when the run ends, so it is not awaited here
    void vscode.commands.executeCommand('testing.runAll');
    const pid = Number(await waitFor('the slow command to start', () => existsSync(file('slow.pid')) && readFileSync(file('slow.pid'), 'utf8').trim()));
    await vscode.commands.executeCommand('testing.cancelRun');
    await waitFor('the run to end', () => runs.length > before && runs[runs.length - 1].ended);
    await waitFor('the command to stop', () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 10000);
  });
});
