/* Runs inside the VS Code extension host. */
const assert = require('assert');
const vscode = require('vscode');

const until = async (check, what, timeout = 15_000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const graphTab = () =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('gitNetworkLive'));

exports.run = async () => {
  const id = 'tuncaycelikkanat.git-network-live';
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, `${id} is installed`);
  await until(() => extension.isActive, 'activation');
  assert.strictEqual(graphTab(), undefined, 'the graph stays closed on startup');

  const contributed = extension.packageJSON.contributes.commands.map((item) => item.command);
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const command of contributed) assert.ok(registered.has(command), `${command} is registered`);

  await vscode.commands.executeCommand('gitNetworkLive.open');
  const tab = await until(graphTab, 'the graph tab');
  assert.match(tab.label, /repo/);
  console.log(`E2E OK on VS Code ${vscode.version}: ${contributed.length} commands, tab "${tab.label}"`);
};
