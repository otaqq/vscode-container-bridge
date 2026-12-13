import { spawn, type ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import {
  LanguageClient,
  RevealOutputChannelOn,
  type InitializeParams,
  type LanguageClientOptions,
  type StaticFeature,
} from 'vscode-languageclient/node';
import { shellQuote } from './command';
import { remoteToLocal, toRemote, type Roots } from './paths';
import { settingsSection, type ResolvedLanguageServer } from './settings';

const KILL_DELAY_MS = 3000;

/** A language server to run for a workspace folder. */
export interface Wanted {
  folder: vscode.WorkspaceFolder;
  setting: ResolvedLanguageServer;
  roots: Roots;
}

/** A language server of one workspace folder. */
interface Server {
  key: string;
  /** What it was started with: a change of the settings restarts it. */
  fingerprint: string;
  folder: vscode.WorkspaceFolder;
  setting: ResolvedLanguageServer;
  client: LanguageClient;
  process?: ChildProcess;
}

/** Starts, restarts and stops the language servers of the settings. */
export class LanguageServers implements vscode.Disposable {
  private servers = new Map<string, Server>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly log: (line: string) => void) {}

  /**
   * Starts the servers that are new or changed, and stops those that are gone or changed. Calls run one after another,
   * so that a server is never started twice.
   */
  update(wanted: Wanted[]): Promise<void> {
    this.queue = this.queue.then(() => this.apply(wanted)).catch((e: unknown) => this.log(`language servers: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
    return this.queue;
  }

  private async apply(wanted: Wanted[]): Promise<void> {
    const next = new Map(wanted.map((w) => [`${w.folder.uri.toString()}::${w.setting.id}`, w]));
    const stopping: Promise<void>[] = [];
    for (const [key, server] of this.servers) {
      const w = next.get(key);
      if (w && fingerprint(w) === server.fingerprint) {
        next.delete(key);
        continue;
      }
      this.servers.delete(key);
      stopping.push(this.stop(server));
    }
    await Promise.all(stopping);
    for (const [key, w] of next) this.start(key, w);
  }

  /** The running servers, for the restart command. */
  list(): { key: string; label: string }[] {
    return [...this.servers.values()].map((s) => ({ key: s.key, label: label(s.setting, s.folder) }));
  }

  async restart(key: string): Promise<void> {
    const server = this.servers.get(key);
    if (!server) return;
    const name = label(server.setting, server.folder);
    this.log(`${name}: restarting`);
    const { client } = server;
    // restart() stops first, and a client that is not running (it gave up starting) cannot be stopped: start it
    await this.stopProcess(server, () =>
      client.isRunning() ? client.restart() : client.start().catch((e: unknown) => this.log(`${name}: could not start: ${e instanceof Error ? e.message : String(e)}`)),
    );
  }

  dispose(): Promise<void> {
    return this.update([]);
  }

  private start(key: string, w: Wanted): void {
    const { folder, setting, roots } = w;
    const name = label(setting, folder);
    const server: Server = { key, fingerprint: fingerprint(w), folder, setting, client: undefined as unknown as LanguageClient };
    const commandLine = `${setting.targetSetting.exec} sh -c ${shellQuote(`cd ${shellQuote(roots.remote)} || exit 1\n${setting.run}`)}`;

    const serverOptions = async () => {
      this.log(`${name}: ${setting.targetSetting.exec} -- ${setting.run}`);
      // Its own process group, so that what `exec` starts can be stopped with it
      const child = spawn('sh', ['-c', commandLine], { cwd: folder.uri.fsPath, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      child.on('exit', (code, signal) => this.log(`${name}: exited (${signal ?? code})`));
      server.process = child;
      return { process: child, detached: true };
    };

    const remoteRoot = vscode.Uri.from({ scheme: 'file', path: roots.remote }).toString();
    const clientOptions: LanguageClientOptions = {
      documentSelector: setting.languages.map((language) => ({
        scheme: 'file',
        language,
        pattern: { baseUri: remoteRoot, pattern: setting.files ?? '**/*' },
      })),
      // The server sees the target's root as its only workspace folder
      workspaceFolder: { uri: vscode.Uri.file(roots.local), name: folder.name, index: folder.index },
      initializationOptions: setting.initializationOptions,
      uriConverters: {
        code2Protocol: (uri) => {
          const remote = uri.scheme === 'file' ? toRemote(uri.fsPath, roots) : undefined;
          return remote === undefined ? uri.toString() : vscode.Uri.from({ scheme: 'file', path: remote }).toString();
        },
        protocol2Code: (value) => {
          const uri = vscode.Uri.parse(value);
          const local = uri.scheme === 'file' ? remoteToLocal(uri.path, roots) : undefined;
          return local === undefined ? uri : vscode.Uri.file(local);
        },
      },
      middleware: {
        workspace: {
          configuration: (params) => params.items.map((item) => settingsSection(setting.settings, item.section ?? undefined)),
          // A watcher with a plain glob ("**/*.rb") sees every folder of the window: the server cannot read the others
          // (event.uri is already converted: a file outside the maps kept its local path)
          didChangeWatchedFile: (event, next) => (isRemote(event.uri, roots) ? next(event) : Promise.resolve()),
        },
      },
      revealOutputChannelOn: RevealOutputChannelOn.Never,
    };

    const client = new LanguageClient(`containerBridge.${setting.id}`, name, serverOptions, clientOptions);
    client.registerFeature(rootPathFeature(roots.remote));
    server.client = client;
    this.servers.set(key, server);
    client.start().catch((e: unknown) => this.log(`${name}: could not start: ${e instanceof Error ? e.message : String(e)}`));
  }

  private async stop(server: Server): Promise<void> {
    this.log(`${label(server.setting, server.folder)}: stopping`);
    await this.stopProcess(server, async () => {
      try {
        await server.client.dispose(KILL_DELAY_MS);
      } catch {
        // Not running, or it did not answer shutdown: the process is stopped below
      }
    });
  }

  /**
   * Runs `action` (which ends the connection) and then stops the process group if it is still there: closing stdin
   * ends `docker compose exec` and `kubectl exec`, but a process that does not exit would keep them waiting.
   */
  private async stopProcess(server: Server, action: () => Promise<void>): Promise<void> {
    const child = server.process;
    await action();
    if (!child || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    const pid = child.pid;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          // Already gone
        }
        resolve();
      }, KILL_DELAY_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

/** Whether a URI sent to the server is a file in the container, that is, inside one of the maps. */
function isRemote(value: string, roots: Roots): boolean {
  const uri = vscode.Uri.parse(value);
  return uri.scheme === 'file' && remoteToLocal(uri.path, roots) !== undefined;
}

function label(setting: ResolvedLanguageServer, folder: vscode.WorkspaceFolder): string {
  return `${setting.id} [${folder.name}]`;
}

function fingerprint(w: Wanted): string {
  return JSON.stringify([w.setting, w.roots]);
}

/** rootPath (deprecated, but some servers read it) is the root in the container, as rootUri is. */
function rootPathFeature(remoteRoot: string): StaticFeature {
  return {
    fillInitializeParams: (params: InitializeParams) => {
      params.rootPath = remoteRoot;
    },
    fillClientCapabilities: () => undefined,
    initialize: () => undefined,
    getState: () => ({ kind: 'static' }),
    clear: () => undefined,
  };
}
