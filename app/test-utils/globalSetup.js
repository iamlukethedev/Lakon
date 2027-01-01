const { execFileSync } = require('node:child_process');
const path = require('node:path');

module.exports = () => {
  // A zone far from UTC, so date tests cannot pass by accident.
  process.env.TZ = 'Pacific/Auckland';
  // Screens under test are always built from the current compiler and examples.
  const app = path.join(__dirname, '..');
  execFileSync('npm', ['run', '--silent', 'lakon'], { cwd: app, stdio: 'pipe' });
};
