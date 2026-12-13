// Runs inside VS Code (extensionTestsPath): runs the demo's checks, then waits while screenshot.sh takes the picture.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(get, ms = 30000) {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(200)) if (get()) return;
  throw new Error('timed out');
}

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const uri = (rel) => vscode.Uri.file(path.join(root, rel));
  const { testController } = await vscode.extensions.all.find((e) => e.packageJSON.name === 'vscode-container-bridge').activate();
  await sleep(2000);

  const shipping = await vscode.workspace.openTextDocument(uri('src/shipping.ts'));
  const editor = await vscode.window.showTextDocument(shipping);
  await editor.edit((e) => e.replace(new vscode.Range(1, 0, 1, 1000), "  const free: boolean = total >= 5000 ? 'yes' : false;\n  return free ? 0 : 500;"));
  await shipping.save();
  await waitFor(() => vscode.languages.getDiagnostics(uri('src/shipping.ts')).length > 0).catch((e) => {
    console.error(JSON.stringify(vscode.languages.getDiagnostics().map(([u, d]) => [u.fsPath, d.length])));
    throw e;
  });

  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri('src/cart.test.ts')));
  await vscode.commands.executeCommand('workbench.view.testing.focus');
  await vscode.commands.executeCommand('testing.runAll');
  await vscode.commands.executeCommand('workbench.actions.view.problems');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri('src/cart.test.ts')));
  const leaves = [];
  const walk = (items) => items.forEach((i) => (i.children.size ? walk(i.children) : leaves.push(i)));
  walk(testController.items);
  // The failing test last: it stays selected
  leaves.sort((a, b) => a.label.endsWith('takes a discount off') - b.label.endsWith('takes a discount off'));
  for (const item of leaves) await vscode.commands.executeCommand('vscode.revealTestInExplorer', item);
  await vscode.commands.executeCommand('notifications.clearAll');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri('src/cart.test.ts')), { preview: false });
  await sleep(2000);

  fs.writeFileSync(process.env.SHOT_READY, '');
  await waitFor(() => fs.existsSync(process.env.SHOT_DONE), 60000);
};
