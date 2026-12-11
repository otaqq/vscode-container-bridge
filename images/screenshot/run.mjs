// Opens a copy of the demo workspace in VS Code, with this repository's node_modules/.bin on PATH, with the extension (see drive.cjs); screenshot.sh starts it.
import { runTests } from '@vscode/test-electron';
import { cpSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = mkdtempSync(path.join(tmpdir(), 'vcc-shot-'));
const workspace = path.join(tmp, 'demo');
cpSync(path.join(root, 'images/demo'), workspace, { recursive: true, filter: (f) => path.basename(f) !== 'node_modules' });
symlinkSync(path.join(root, 'node_modules'), path.join(workspace, 'node_modules'));
process.env.PATH = `${path.join(root, 'node_modules/.bin')}${path.delimiter}${process.env.PATH}`;
const user = path.join(tmp, 'user');
mkdirSync(path.join(user, 'User'), { recursive: true });
writeFileSync(
  path.join(user, 'User/settings.json'),
  JSON.stringify({
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'chat.disableAIFeatures': true,
    'window.commandCenter': false,
    'editor.minimap.enabled': false,
    'testing.automaticallyOpenTestResults': 'neverOpen',
    'security.workspace.trust.enabled': false,
    'typescript.validate.enable': false,
  }),
);

await runTests({
  version: process.env.VSCODE_VERSION || 'stable',
  extensionDevelopmentPath: root,
  extensionTestsPath: path.join(root, 'images/screenshot/drive.cjs'),
  launchArgs: [workspace, '--disable-extensions', `--user-data-dir=${user}`],
});
