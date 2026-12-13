// A small language server for the integration tests, without dependencies. It tells what it was given: the root and
// folders in the initialize request, its settings and the documents it sees, so the tests can check the path mapping.
const fs = require('node:fs');

let buffer = Buffer.alloc(0);
let init;
let config;
let nextId = 1;
const watched = [];

fs.writeFileSync('server.pid', String(process.pid));

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function handle(m) {
  switch (m.method) {
    case 'initialize':
      init = m.params;
      return send({ id: m.id, result: { capabilities: { textDocumentSync: 1, completionProvider: {}, definitionProvider: true } } });
    case 'initialized':
      send({
        id: `register-${nextId++}`,
        method: 'client/registerCapability',
        params: { registrations: [{ id: 'watcher', method: 'workspace/didChangeWatchedFiles', registerOptions: { watchers: [{ globPattern: '**/*.txt' }] } }] },
      });
      return send({ id: `config-${nextId++}`, method: 'workspace/configuration', params: { items: [{ section: 'fixture' }, { section: 'fixture.greeting' }, { section: 'missing' }] } });
    case 'workspace/didChangeWatchedFiles':
      return watched.push(...m.params.changes.map((c) => c.uri));
    case 'textDocument/didOpen':
      return send({
        method: 'textDocument/publishDiagnostics',
        params: { uri: m.params.textDocument.uri, diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: `seen ${m.params.textDocument.uri}` }] },
      });
    case 'textDocument/completion':
      return send({
        id: m.id,
        result: [
          { label: `rootUri=${init.rootUri}` },
          { label: `rootPath=${init.rootPath}` },
          { label: `folders=${(init.workspaceFolders || []).map((f) => f.uri).join(',')}` },
          { label: `init=${JSON.stringify(init.initializationOptions)}` },
          { label: `config=${JSON.stringify(config)}` },
          { label: `watched=${watched.join(',')}` },
        ],
      });
    case 'textDocument/definition':
      return send({ id: m.id, result: { uri: `${init.rootUri}/lib/target.txt`, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } } } });
    case 'shutdown':
      return send({ id: m.id, result: null });
    case 'exit':
      return process.exit(0);
    default:
      if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: `not handled: ${m.method}` } });
      else if (m.id !== undefined && String(m.id).startsWith('config-')) config = m.result;
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString();
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
process.stdin.on('end', () => process.exit(0));
