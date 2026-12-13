/// <reference types="mocha" />
import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

const folderUri = () => (vscode.workspace.workspaceFolders as readonly vscode.WorkspaceFolder[])[0].uri;
const file = (rel: string) => path.join(folderUri().fsPath, rel);

async function waitFor<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 20000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await get();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The "container" is this machine: the target's remoteRoot is a symbolic link to the fixture's lsp folder, at another
 * path, so the server sees other paths than VS Code and every path has to be mapped.
 */
describe('Container Bridge language servers', function () {
  this.timeout(60000);
  let base: string;
  let remote: string;
  const config = () => vscode.workspace.getConfiguration('containerBridge', folderUri());

  before(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'vscode-container-bridge-remote-'));
    remote = path.join(base, 'app');
    symlinkSync(file('lsp'), remote);
    await config().update(
      'targets',
      { ...config().get<object>('targets'), lsp: { exec: 'env', localRoot: 'lsp', remoteRoot: remote } },
      vscode.ConfigurationTarget.WorkspaceFolder,
    );
    await config().update(
      'languageServers',
      [
        {
          id: 'fixture',
          target: 'lsp',
          run: 'node server.js',
          languages: ['plaintext'],
          files: '**/*.txt',
          initializationOptions: { mode: 'test' },
          settings: { fixture: { greeting: 'hello' } },
        },
      ],
      vscode.ConfigurationTarget.WorkspaceFolder,
    );
  });

  after(async () => {
    await config().update('languageServers', undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    rmSync(base, { recursive: true, force: true });
    rmSync(file('src/watched.txt'), { force: true });
    rmSync(file('lsp/watched.txt'), { force: true });
  });

  it('starts the server and maps the paths of the documents both ways', async () => {
    const uri = vscode.Uri.file(file('lsp/doc.txt'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const problems = await waitFor('the diagnostics of the server', () => {
      const d = vscode.languages.getDiagnostics(uri);
      return d.length > 0 && d;
    });
    assert.equal(problems[0].message, `seen ${vscode.Uri.file(path.join(remote, 'doc.txt')).toString()}`);
  });

  it('gives the server the root in the container, its initialization options and its settings', async () => {
    const uri = vscode.Uri.file(file('lsp/doc.txt'));
    const list = await waitFor('completion', async () => {
      const l = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(0, 0));
      return l.items.some((i) => String(i.label).startsWith('rootUri=')) && l;
    });
    const labels = list.items.map((i) => String(i.label));
    const remoteUri = vscode.Uri.file(remote).toString();
    assert.ok(labels.includes(`rootUri=${remoteUri}`), labels.join('\n'));
    assert.ok(labels.includes(`rootPath=${remote}`), labels.join('\n'));
    assert.ok(labels.includes(`folders=${remoteUri}`), labels.join('\n'));
    assert.ok(labels.includes('init={"mode":"test"}'), labels.join('\n'));
    assert.ok(labels.includes('config=[{"greeting":"hello"},"hello",null]'), labels.join('\n'));
  });

  it('tells the server about changed files in the target only, at their paths in the container', async () => {
    const uri = vscode.Uri.file(file('lsp/doc.txt'));
    writeFileSync(file('src/watched.txt'), 'outside\n');
    writeFileSync(file('lsp/watched.txt'), 'inside\n');
    const watched = await waitFor('the server to see the new file', async () => {
      const l = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(0, 0));
      const label = l.items.map((i) => String(i.label)).find((i) => i.startsWith('watched=') && i.includes('watched.txt'));
      return label;
    });
    assert.equal(watched, `watched=${vscode.Uri.file(path.join(remote, 'watched.txt')).toString()}`);
  });

  it('opens a definition the server gives in the container at the local path', async () => {
    const uri = vscode.Uri.file(file('lsp/doc.txt'));
    const locations = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', uri, new vscode.Position(0, 0));
    assert.equal(locations.length, 1);
    const target = 'targetUri' in locations[0] ? locations[0].targetUri : locations[0].uri;
    assert.equal(target.fsPath, file('lsp/lib/target.txt'));
  });

  it('leaves the files outside the target alone', async () => {
    const uri = vscode.Uri.file(file('src/note.txt'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(vscode.languages.getDiagnostics(uri).filter((d) => d.message.startsWith('seen ')).length, 0);
  });

  it('stops the server when it is removed from the settings', async () => {
    const pid = Number(await waitFor('the server pid', () => existsSync(file('lsp/server.pid')) && readFileSync(file('lsp/server.pid'), 'utf8').trim()));
    assert.ok(alive(pid));
    await config().update('languageServers', [], vscode.ConfigurationTarget.WorkspaceFolder);
    await waitFor('the server to stop', () => !alive(pid), 15000);
  });
});

/** A server that cannot start until its container is up, like one whose target is down when the window opens. */
describe('Container Bridge language server that failed to start', function () {
  this.timeout(60000);
  let base: string;
  const config = () => vscode.workspace.getConfiguration('containerBridge', folderUri());

  before(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'vscode-container-bridge-remote-'));
    symlinkSync(file('lsp'), path.join(base, 'app'));
    rmSync(file('lsp/server.pid'), { force: true });
    await config().update(
      'targets',
      { ...config().get<object>('targets'), lsp: { exec: 'env', localRoot: 'lsp', remoteRoot: path.join(base, 'app') } },
      vscode.ConfigurationTarget.WorkspaceFolder,
    );
    await config().update(
      'languageServers',
      [{ id: 'down', target: 'lsp', run: 'echo x >> attempts.log; test -f ready || exit 1; node server.js', languages: ['plaintext'] }],
      vscode.ConfigurationTarget.WorkspaceFolder,
    );
  });

  after(async () => {
    await config().update('languageServers', undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    rmSync(base, { recursive: true, force: true });
    for (const f of ['attempts.log', 'ready', 'server.pid']) rmSync(file(`lsp/${f}`), { force: true });
  });

  it('starts it with Restart Language Server once the target is up', async () => {
    const attempts = () => (existsSync(file('lsp/attempts.log')) ? readFileSync(file('lsp/attempts.log'), 'utf8').split('\n').length - 1 : 0);
    await waitFor('the client to give up', () => attempts() >= 5);
    await new Promise((r) => setTimeout(r, 1000));
    const given = attempts();
    writeFileSync(file('lsp/ready'), '');
    await vscode.commands.executeCommand('containerBridge.restartLanguageServer');
    const pid = Number(await waitFor('the server pid', () => existsSync(file('lsp/server.pid')) && readFileSync(file('lsp/server.pid'), 'utf8').trim()));
    assert.ok(alive(pid));
    assert.equal(attempts(), given + 1);
  });
});
