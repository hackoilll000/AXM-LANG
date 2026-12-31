const { spawn } = require('child_process');
exports.activate = function activate(context) {
  const proc = spawn('axmc', ['lsp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  context.subscriptions.push({ dispose: () => proc.kill() });
};
exports.deactivate = function deactivate() {};
