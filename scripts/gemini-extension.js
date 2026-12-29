'use strict';
// Assemble a standalone Gemini CLI extension without putting Gemini's
// automatically loaded hooks at the root of the Claude Code plugin.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const entries = [
  ['gemini/gemini-extension.json', 'gemini-extension.json'],
  ['gemini/GEMINI.md', 'GEMINI.md'],
  ['gemini/hooks', 'hooks'],
  ['bin', 'bin'], ['src', 'src'], ['ui', 'ui'],
  ['package.json', 'package.json'], ['LICENSE', 'LICENSE'],
];

function stage(folder) {
  const absolute = path.resolve(folder);
  // Resolve the existing parent before checking the destination. This also
  // handles a symlinked parent and prevents staging inside a source tree.
  const destination = path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
  for (const [source] of entries) {
    const rel = path.relative(fs.realpathSync(path.join(root, source)), destination);
    if (!rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
      throw new Error('Destination must be outside the extension source trees');
    }
  }
  // Only create a new directory: never mix a new extension with stale files,
  // overwrite a checkout, or copy into a symlink to an existing directory.
  fs.mkdirSync(destination);
  for (const [source, target] of entries) {
    fs.cpSync(path.join(root, source), path.join(destination, target), {
      recursive: true, force: false, errorOnExist: true,
      filter: (from) => {
        if (fs.lstatSync(from).isSymbolicLink()) throw new Error('Extension sources must not contain symlinks');
        return true;
      },
    });
  }
  return destination;
}

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/gemini-extension.js <new-folder>');
    process.exitCode = 2;
  } else {
    try {
      console.log('Gemini CLI extension staged at ' + stage(process.argv[2]));
    } catch (err) {
      console.error('Could not stage Gemini CLI extension: ' + err.message);
      process.exitCode = 1;
    }
  }
}
