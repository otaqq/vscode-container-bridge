import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import * as vscode from 'vscode';
import { buildCommandLine, containerScript, expandCommand, reportOutput, usesFiles, usesReportFile } from './command';
import { placeCases, type FileLookup } from './locate';
import { parseJunit } from './parsers/junit';
import { parseRegex } from './parsers/regex';
import { parseSarif } from './parsers/sarif';
import { TeamcityStream } from './parsers/teamcity';
import type { Problem, Severity, TestCaseResult } from './parsers/types';
import { LanguageServers, type Wanted } from './languageServers';
import { targetRoots, toRelative, type Roots } from './paths';
import { reportsScript, splitReports, staticFolders } from './results';
import { runShell } from './runner';
import { resolveChecks, resolveLanguageServers, type ResolvedCheck } from './settings';

const SAVE_DELAY_MS = 300;
const LOG_CHECK_MS = 2000;

/** A configured check in one workspace folder, with what it is doing now. */
interface Check {
  folder: vscode.WorkspaceFolder;
  setting: ResolvedCheck;
  roots: Roots;
  /** For test checks (kind junit): the check's item in the Testing panel. */
  rootItem?: vscode.TestItem;
  testFiles: Set<string>;
  diagnostics: vscode.DiagnosticCollection;
  disposables: vscode.Disposable[];
  pending: Set<string>;
  timer?: NodeJS.Timeout;
  running?: AbortController;
  /** Runs started outside, by the local log they write (`results`). */
  sessions: Map<string, Session>;
}

/** A test run started outside: its log is shown while it grows, and its reports are read when the log goes. */
interface Session {
  run: vscode.TestRun;
  startedMs: number;
  offset: number;
  decoder: StringDecoder;
  /** Reading the log, one read at a time. */
  reading: Promise<void>;
  /** Looks for the log now and then: removing its folder does not always tell the watcher that the log is gone. */
  check: NodeJS.Timeout;
  /** Shows each test as the log gives it (`stream`). */
  stream?: (text: string) => void;
}

type ItemInfo = { check: Check; file?: string };

let output: vscode.OutputChannel;
let controller: vscode.TestController;
let status: vscode.StatusBarItem;
let servers: LanguageServers;
let checks: Check[] = [];
const itemInfo = new WeakMap<vscode.TestItem, ItemInfo>();

/** What `activate` returns: the extension's API for other extensions and for tests. */
export interface Api {
  testController: vscode.TestController;
}

export function activate(context: vscode.ExtensionContext): Api {
  output = vscode.window.createOutputChannel('Container Bridge');
  controller = vscode.tests.createTestController('containerBridge', 'Container Bridge');
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  status.command = 'containerBridge.showOutput';
  controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, runRequest, true);
  servers = new LanguageServers(log);

  context.subscriptions.push(
    output,
    controller,
    status,
    vscode.commands.registerCommand('containerBridge.showOutput', () => output.show()),
    vscode.commands.registerCommand('containerBridge.restartLanguageServer', restartLanguageServer),
    vscode.workspace.onDidSaveTextDocument(onSave),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('containerBridge') && reload()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => reload()),
    { dispose: () => disposeChecks() },
  );
  reload();
  return { testController: controller };
}

export function deactivate(): Promise<void> | undefined {
  disposeChecks();
  return servers?.dispose();
}

function disposeChecks(): void {
  for (const c of checks) {
    c.running?.abort();
    c.sessions.forEach((s) => {
      clearInterval(s.check);
      s.run.end();
    });
    c.sessions.clear();
    clearTimeout(c.timer);
    c.diagnostics.dispose();
    c.disposables.forEach((d) => d.dispose());
  }
  checks = [];
  controller?.items.replace([]);
}

/** Reads the settings of every workspace folder, lists the test files and starts the language servers. */
function reload(): void {
  disposeChecks();
  const folders = vscode.workspace.workspaceFolders ?? [];
  const roots: vscode.TestItem[] = [];
  const wanted: Wanted[] = [];
  for (const folder of folders) {
    const config = vscode.workspace.getConfiguration('containerBridge', folder.uri);
    const { checks: resolved, problems: checkProblems } = resolveChecks(config.get('targets'), config.get('checks'));
    const { servers: serverSettings, problems: serverProblems } = resolveLanguageServers(config.get('targets'), config.get('languageServers'));
    const problems = [...checkProblems, ...serverProblems];
    for (const p of problems) log(`[${folder.name}] settings: ${p}`);
    if (problems.length) {
      void vscode.window.showWarningMessage(`Container Bridge: ${problems.length} problem(s) in the settings of ${folder.name}. See the output.`);
    }
    for (const setting of resolved) {
      const check: Check = {
        folder,
        setting,
        roots: targetRoots(folder.uri.fsPath, setting.targetSetting),
        testFiles: new Set(),
        diagnostics: vscode.languages.createDiagnosticCollection(`container-bridge:${setting.id}`),
        disposables: [],
        pending: new Set(),
        sessions: new Map(),
      };
      if (setting.kind === 'junit') {
        const label = folders.length > 1 ? `${setting.id} (${folder.name})` : setting.id;
        check.rootItem = controller.createTestItem(`${folder.uri.toString()}::${setting.id}`, label);
        itemInfo.set(check.rootItem, { check });
        roots.push(check.rootItem);
        if (setting.tests) void discover(check, setting.tests);
        if (setting.results) watchResults(check);
      }
      checks.push(check);
    }
    for (const setting of serverSettings) wanted.push({ folder, setting, roots: targetRoots(folder.uri.fsPath, setting.targetSetting) });
  }
  controller.items.replace(roots);
  log(`${checks.length} check(s): ${checks.map((c) => `${c.setting.id} [${c.folder.name}]`).join(', ') || 'none'}`);
  log(`${wanted.length} language server(s): ${wanted.map((w) => `${w.setting.id} [${w.folder.name}]`).join(', ') || 'none'}`);
  void servers.update(wanted);
}

async function restartLanguageServer(): Promise<void> {
  const running = servers.list();
  if (running.length === 0) {
    void vscode.window.showInformationMessage('Container Bridge: no language server is configured.');
    return;
  }
  const picked = running.length === 1 ? running[0] : await vscode.window.showQuickPick(running, { placeHolder: 'Language server to restart' });
  if (picked) await servers.restart(picked.key);
}

async function discover(check: Check, glob: string): Promise<void> {
  const pattern = new vscode.RelativePattern(vscode.Uri.file(check.roots.local), glob);
  const add = (uri: vscode.Uri) => {
    const rel = toRelative(uri.fsPath, check.roots.local);
    if (rel) check.testFiles.add(rel);
    fileItem(check, uri.fsPath);
  };
  for (const uri of await vscode.workspace.findFiles(pattern, '**/node_modules/**')) add(uri);
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);
  watcher.onDidCreate(add);
  watcher.onDidDelete((uri) => {
    const rel = toRelative(uri.fsPath, check.roots.local);
    if (rel) check.testFiles.delete(rel);
    check.rootItem?.children.delete(fileItemId(check, uri.fsPath));
  });
  check.disposables.push(watcher);
}

function fileItemId(check: Check, file: string): string {
  return `${check.rootItem?.id}::${vscode.Uri.file(file).toString()}`;
}

/** The item of a test file, created when it is not there yet. */
function fileItem(check: Check, file: string): vscode.TestItem {
  const root = check.rootItem as vscode.TestItem;
  const id = fileItemId(check, file);
  const existing = root.children.get(id);
  if (existing) return existing;
  const item = controller.createTestItem(id, toRelative(file, check.roots.local) ?? file, vscode.Uri.file(file));
  itemInfo.set(item, { check, file });
  root.children.add(item);
  return item;
}

/** ▶ in the Testing panel: runs whole files (or everything). */
async function runRequest(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
  const run = controller.createTestRun(request);
  const groups = new Map<Check, Set<string> | 'all'>();
  const items = request.include ?? checks.flatMap((c) => (c.rootItem ? [c.rootItem] : []));
  for (const item of items) {
    const info = itemInfo.get(item) ?? (item.parent ? itemInfo.get(item.parent) : undefined);
    if (!info) continue;
    const current = groups.get(info.check);
    if (!info.file || current === 'all') groups.set(info.check, 'all');
    else groups.set(info.check, (current ?? new Set()).add(info.file));
  }

  try {
    for (const [check, files] of groups) {
      if (token.isCancellationRequested) break;
      const command = check.setting.run ?? check.setting.onSave?.run;
      if (!command || !check.rootItem) continue;
      const relative = files === 'all' ? [] : [...files].map((f) => toRelative(f, check.roots.local)).filter((f): f is string => !!f);
      const started = files === 'all' ? [...childrenOf(check.rootItem)] : [...files].map((f) => fileItem(check, f));
      started.forEach((i) => run.started(i));
      await execute(check, command, relative, token, run);
    }
  } catch (e) {
    showError(e, run);
  } finally {
    run.end();
  }
}

function* childrenOf(item: vscode.TestItem): Iterable<vscode.TestItem> {
  for (const [, child] of item.children) yield child;
}

/** Saving a file runs the checks whose `onSave.files` match it. */
function onSave(doc: vscode.TextDocument): void {
  for (const check of checks) {
    const glob = check.setting.onSave?.files;
    if (!glob) continue;
    const relative = toRelative(doc.uri.fsPath, check.roots.local);
    if (!relative) continue;
    if (vscode.languages.match({ pattern: new vscode.RelativePattern(vscode.Uri.file(check.roots.local), glob) }, doc) === 0) continue;
    check.pending.add(relative);
    clearTimeout(check.timer);
    check.timer = setTimeout(() => void flush(check), SAVE_DELAY_MS);
  }
}

/** Runs the check for the saved files; files saved while it runs wait for the next run. */
async function flush(check: Check): Promise<void> {
  if (check.running || check.pending.size === 0) return;
  const files = [...check.pending];
  check.pending.clear();
  const command = check.setting.onSave?.run ?? check.setting.run;
  if (command) {
    if (check.rootItem) {
      const run = controller.createTestRun(new vscode.TestRunRequest(), `${check.setting.id}: ${files.join(' ')}`, true);
      try {
        await execute(check, command, files, run.token, run);
      } catch (e) {
        showError(e, run);
      } finally {
        run.end();
      }
    } else {
      const source = new vscode.CancellationTokenSource();
      try {
        await execute(check, command, files, source.token);
      } catch (e) {
        showError(e);
      } finally {
        source.dispose();
      }
    }
  }
  if (check.pending.size) void flush(check);
}

async function execute(check: Check, command: string, files: string[], token: vscode.CancellationToken, run?: vscode.TestRun): Promise<void> {
  const { exec, remoteRoot } = check.setting.targetSetting;
  const nonce = usesReportFile(command) ? randomBytes(8).toString('hex') : undefined;
  const reportFile = nonce ? `/tmp/vscode-container-bridge-${nonce}.out` : undefined;
  const inside = expandCommand(command, files, reportFile);
  const script = containerScript(remoteRoot, inside, nonce && reportFile ? { file: reportFile, nonce } : undefined);
  const abort = new AbortController();
  check.running = abort;
  const cancel = token.onCancellationRequested(() => abort.abort());
  updateStatus();
  log(`[${check.folder.name}] ${check.setting.id}: ${exec} -- ${inside}`);
  const started = Date.now();
  try {
    const outcome = await runShell(buildCommandLine(exec, script), check.folder.uri.fsPath, {
      signal: abort.signal,
      onStdout: run && streamResults(check, run),
      onStderr: (text) => {
        output.append(text);
        run?.appendOutput(text.replace(/\r?\n/g, '\r\n'));
      },
    });
    log(`[${check.folder.name}] ${check.setting.id}: exit ${outcome.code}${outcome.cancelled ? ' (stopped)' : ''} in ${Date.now() - started} ms`);
    if (outcome.cancelled) return;
    const report = reportOutput(outcome.stdout, nonce);
    const scope = usesFiles(command) ? files.map((f) => path.join(check.roots.local, f)) : 'all';
    if (!applyReport(check, report, scope, outcome.code, run)) {
      failedToRun(check, `exit ${outcome.code}`, outcome.stderr || outcome.stdout, files, run);
    }
  } finally {
    cancel.dispose();
    check.running = undefined;
    updateStatus();
  }
}

/**
 * Reads the report and shows it. False when the command failed without a report: no JUnit or SARIF document, or a
 * non-zero exit with no line matching the pattern (a tool that finds problems prints them).
 */
function applyReport(check: Check, report: string, scope: string[] | 'all', code: number | null, run?: vscode.TestRun): boolean {
  const s = check.setting;
  if (s.kind === 'junit') {
    const raw = parseJunit(report);
    if (!raw) return code === 0;
    const cases = placeCases(raw, lookup(check));
    if (run) applyTests(check, cases, run, scope);
    return true;
  }
  const problems = s.kind === 'sarif' ? parseSarif(report, check.roots) : parseRegex(report, s.pattern ?? [], s.severity ?? 'error', check.roots);
  if (!problems) return code === 0;
  if (s.kind === 'regex' && problems.length === 0 && code !== 0) return false;
  setDiagnostics(check, problems, scope);
  return true;
}

function lookup(check: Check): FileLookup {
  return {
    roots: check.roots,
    testFiles: [...check.testFiles],
    exists: (f) => existsSync(f),
    read: (f) => {
      try {
        return readFileSync(f, 'utf8');
      } catch {
        return undefined;
      }
    },
  };
}

/** Shows test results in the Testing panel, and failures in the Problems panel. */
function applyTests(check: Check, cases: TestCaseResult[], run: vscode.TestRun, scope: string[] | 'all'): void {
  const root = check.rootItem as vscode.TestItem;
  const byFile = new Map<string | undefined, TestCaseResult[]>();
  for (const c of cases) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
  const problems: Problem[] = [];

  for (const [file, fileCases] of byFile) {
    const parent = file ? fileItem(check, file) : root;
    const uri = file ? vscode.Uri.file(file) : undefined;
    const items = fileCases.map((c) => {
      const item = controller.createTestItem(`${parent.id}::${c.id}`, c.name, uri);
      if (c.line) item.range = new vscode.Range(c.line - 1, 0, c.line - 1, 0);
      return item;
    });
    if (file) parent.children.replace(items);
    else items.forEach((i) => parent.children.add(i));

    fileCases.forEach((c, i) => {
      report(run, items[i], c);
      if (file && (c.status === 'failed' || c.status === 'errored')) {
        problems.push({ file, line: c.failureLine ?? c.line, severity: 'error', message: `${c.name}\n${c.message ?? c.status}` });
      }
    });
    if (file) {
      if (fileCases.some((c) => c.status === 'failed' || c.status === 'errored')) run.failed(parent, []);
      else if (fileCases.some((c) => c.status === 'passed')) run.passed(parent);
      else run.skipped(parent);
    }
  }
  const ran = [...byFile.keys()].filter((f): f is string => !!f);
  setDiagnostics(check, problems, scope === 'all' ? 'all' : [...scope, ...ran]);
}

/** Shows the result of one test. */
function report(run: vscode.TestRun, item: vscode.TestItem, c: TestCaseResult): void {
  if (c.status === 'passed') return run.passed(item, c.durationMs);
  if (c.status === 'skipped') return run.skipped(item);
  const message = new vscode.TestMessage(c.message ?? c.status);
  const line = c.failureLine ?? c.line;
  if (c.file && line) message.location = new vscode.Location(vscode.Uri.file(c.file), new vscode.Position(line - 1, 0));
  if (c.status === 'errored') run.errored(item, message, c.durationMs);
  else run.failed(item, message, c.durationMs);
}

/**
 * Shows each test as the output gives it (`stream`), or undefined when the check has no stream. The first test of a
 * file replaces the file's tests from earlier runs; the JUnit report at the end replaces what was shown.
 */
function streamResults(check: Check, run: vscode.TestRun): ((text: string) => void) | undefined {
  const root = check.rootItem;
  if (check.setting.stream !== 'teamcity' || !root) return undefined;
  const parser = new TeamcityStream();
  const seen = new Set<vscode.TestItem>();
  return (text) => {
    const raw = parser.push(text);
    if (raw.length === 0) return;
    for (const c of placeCases(raw, lookup(check))) {
      const parent: vscode.TestItem = c.file ? fileItem(check, c.file) : root;
      if (parent !== root && !seen.has(parent)) {
        seen.add(parent);
        parent.children.replace([]);
        run.started(parent);
      }
      const id = `${parent.id}::${c.id}`;
      const item = parent.children.get(id) ?? controller.createTestItem(id, c.name, c.file ? vscode.Uri.file(c.file) : undefined);
      if (c.line) item.range = new vscode.Range(c.line - 1, 0, c.line - 1, 0);
      parent.children.add(item);
      report(run, item, c);
    }
  };
}

/**
 * Replaces the check's problems: for the files in scope (the command's ${files}) and the files that have problems
 * now, or all of them when the command looks at everything.
 */
function setDiagnostics(check: Check, problems: Problem[], scope: string[] | 'all'): void {
  if (scope === 'all') check.diagnostics.clear();
  else for (const f of scope) check.diagnostics.delete(vscode.Uri.file(f));
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const p of problems) byFile.set(p.file, [...(byFile.get(p.file) ?? []), diagnostic(check, p)]);
  for (const [file, diagnostics] of byFile) check.diagnostics.set(vscode.Uri.file(file), diagnostics);
}

const SEVERITY: Record<Severity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

function diagnostic(check: Check, p: Problem): vscode.Diagnostic {
  const line = Math.max((p.line ?? 1) - 1, 0);
  const column = Math.max((p.column ?? 1) - 1, 0);
  const endLine = Math.max((p.endLine ?? p.line ?? 1) - 1, line);
  const endColumn = p.endColumn !== undefined ? Math.max(p.endColumn - 1, 0) : Number.MAX_SAFE_INTEGER;
  const d = new vscode.Diagnostic(new vscode.Range(line, column, endLine, endColumn), p.message, SEVERITY[p.severity]);
  d.source = check.setting.id;
  if (p.code) d.code = p.code;
  return d;
}

function failedToRun(check: Check, why: string, text: string, files: string[], run?: vscode.TestRun): void {
  const message = `${check.setting.id} failed (${why}) without a report:\n${tail(text)}`;
  log(message);
  if (run && check.rootItem) {
    run.appendOutput(message.replace(/\r?\n/g, '\r\n'));
    const targets = files.length ? files.map((f) => fileItem(check, path.join(check.roots.local, f))) : [check.rootItem];
    targets.forEach((i) => run.errored(i, new vscode.TestMessage(message)));
  }
  void vscode.window.showWarningMessage(`Container Bridge: ${check.setting.id} failed to run. See the output.`, 'Show Output').then((a) => a && output.show());
}

/** An error of the extension itself while showing results: logged, and the run is still ended by the caller. */
function showError(e: unknown, run?: vscode.TestRun): void {
  const message = `Container Bridge error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
  log(message);
  run?.appendOutput(message.replace(/\r?\n/g, '\r\n'));
  void vscode.window.showErrorMessage('Container Bridge: could not show the results. See the output.', 'Show Output').then((a) => a && output.show());
}

function updateStatus(): void {
  const running = checks.filter((c) => c.running || c.sessions.size > 0).map((c) => c.setting.id);
  if (running.length === 0) {
    status.hide();
    return;
  }
  status.text = `$(sync~spin) ${running.join(', ')}`;
  status.tooltip = 'Container Bridge: running. Click to show the output.';
  status.show();
}

/** Follows the local logs of test runs started outside (`results`): a new log starts a run, and its end ends it. */
function watchResults(check: Check): void {
  const results = check.setting.results as NonNullable<ResolvedCheck['results']>;
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(check.folder, results.log));
  const follow = (uri: vscode.Uri) => {
    const session = check.sessions.get(uri.fsPath) ?? startSession(check, uri);
    session.reading = session.reading.then(() => readLog(session, uri.fsPath));
  };
  watcher.onDidCreate(follow);
  watcher.onDidChange(follow);
  watcher.onDidDelete((uri) => void endSession(check, uri));
  check.disposables.push(watcher);
  // A log written right after its folder is made may come as the folder's event only: look in new folders too
  const pattern = new vscode.RelativePattern(check.folder, results.log);
  for (const dir of staticFolders(results.log)) {
    const folderWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(check.folder, dir), false, true, true);
    folderWatcher.onDidCreate(async () => {
      for (const uri of await vscode.workspace.findFiles(pattern)) if (!check.sessions.has(uri.fsPath)) follow(uri);
    });
    check.disposables.push(folderWatcher);
  }
}


function startSession(check: Check, uri: vscode.Uri): Session {
  const run = controller.createTestRun(new vscode.TestRunRequest(), `${check.setting.id}: ${path.basename(uri.fsPath)}`, true);
  if (check.rootItem) run.started(check.rootItem);
  const session: Session = {
    run,
    startedMs: Date.now(),
    offset: 0,
    decoder: new StringDecoder('utf8'),
    reading: Promise.resolve(),
    check: setInterval(() => existsSync(uri.fsPath) || void endSession(check, uri), LOG_CHECK_MS),
    stream: streamResults(check, run),
  };
  check.sessions.set(uri.fsPath, session);
  log(`[${check.folder.name}] ${check.setting.id}: following ${toRelative(uri.fsPath, check.folder.uri.fsPath) ?? uri.fsPath}`);
  updateStatus();
  return session;
}

/** Shows what was added to the log since the last read; a log that got shorter was written again from the start. */
async function readLog(session: Session, file: string): Promise<void> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch {
    return;
  }
  try {
    const { size } = await handle.stat();
    if (size < session.offset) session.offset = 0;
    if (size === session.offset) return;
    const buffer = Buffer.alloc(size - session.offset);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, session.offset);
    session.offset += bytesRead;
    const text = session.decoder.write(buffer.subarray(0, bytesRead));
    if (!text) return;
    session.run.appendOutput(text.replace(/\r?\n/g, '\r\n'));
    session.stream?.(text);
  } finally {
    await handle.close();
  }
}

/** The log is gone: reads the reports written since the run started, shows them and ends the run. */
async function endSession(check: Check, uri: vscode.Uri): Promise<void> {
  const session = check.sessions.get(uri.fsPath);
  if (!session) return;
  check.sessions.delete(uri.fsPath);
  clearInterval(session.check);
  const { run } = session;
  try {
    await session.reading;
    const { exec, remoteRoot } = check.setting.targetSetting;
    const report = (check.setting.results as NonNullable<ResolvedCheck['results']>).report;
    const nonce = randomBytes(8).toString('hex');
    // A little earlier than the log, for a container clock that is a bit behind
    const script = containerScript(remoteRoot, reportsScript(report, session.startedMs / 1000 - 5, nonce));
    const outcome = await runShell(buildCommandLine(exec, script), check.folder.uri.fsPath);
    const reports = splitReports(outcome.stdout, nonce);
    log(`[${check.folder.name}] ${check.setting.id}: the log is gone; ${reports.length} report(s) in ${report}`);
    const cases: TestCaseResult[] = [];
    for (const r of reports) {
      const raw = parseJunit(r.content);
      if (!raw) {
        log(`[${check.folder.name}] ${check.setting.id}: could not read the report ${r.file}`);
        continue;
      }
      cases.push(...placeCases(raw, lookup(check)));
    }
    if (reports.length === 0 || cases.length === 0) {
      const why = outcome.code === 0 ? `no report in ${report}` : `could not read the reports (exit ${outcome.code}):\n${tail(outcome.stderr)}`;
      const message = `${check.setting.id}: ${why}`;
      log(message);
      run.appendOutput(`\r\n${message.replace(/\r?\n/g, '\r\n')}\r\n`);
      if (check.rootItem) run.errored(check.rootItem, new vscode.TestMessage(message));
      return;
    }
    applyTests(check, cases, run, []);
    if (check.rootItem) {
      if (cases.some((c) => c.status === 'failed' || c.status === 'errored')) run.failed(check.rootItem, []);
      else run.passed(check.rootItem);
    }
  } catch (e) {
    showError(e, run);
  } finally {
    run.end();
    updateStatus();
  }
}

function tail(text: string, lines = 20): string {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join('\n');
}

function log(line: string): void {
  output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);
}
