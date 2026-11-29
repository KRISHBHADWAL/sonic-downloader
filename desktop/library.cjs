'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');

async function stageSavedFileDeletion(filePath, fileSystem = fs.promises) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new TypeError('A saved file must have an absolute path.');
  }

  const stats = await fileSystem.lstat(filePath);
  if (!stats.isSymbolicLink() && !stats.isFile()) {
    throw new Error('Only regular saved files or saved-file links can be deleted from the Sonic library.');
  }

  const stagedPath = path.join(
    path.dirname(filePath),
    '.' + path.basename(filePath) + '.sonic-delete-' + randomUUID()
  );
  await fileSystem.rename(filePath, stagedPath);

  let settled = false;
  return {
    stagedPath,
    async commit() {
      if (settled) return;
      await fileSystem.unlink(stagedPath);
      settled = true;
    },
    async rollback() {
      if (settled) return;
      await fileSystem.rename(stagedPath, filePath);
      settled = true;
    }
  };
}

module.exports = { stageSavedFileDeletion };
