'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isValidSavedDownloadEntry, stageSavedFileDeletion } = require('./library.cjs');

test('stages a regular saved file and restores it when the index update fails', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-library-rollback-'));
  const filePath = path.join(root, 'clip.mp4');
  fs.writeFileSync(filePath, 'media');

  try {
    const staged = await stageSavedFileDeletion(filePath);
    assert.equal(fs.existsSync(filePath), false);
    assert.equal(fs.existsSync(staged.stagedPath), true);

    await staged.rollback();
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'media');
    assert.equal(fs.existsSync(staged.stagedPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('permanently deletes a staged file only when committed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-library-commit-'));
  const filePath = path.join(root, 'clip.mp4');
  fs.writeFileSync(filePath, 'media');

  try {
    const staged = await stageSavedFileDeletion(filePath);
    await staged.commit();
    assert.equal(fs.existsSync(filePath), false);
    assert.equal(fs.existsSync(staged.stagedPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('refuses directories and removes a saved-file symlink without following its target', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-library-reject-'));
  const directoryPath = path.join(root, 'folder');
  const targetPath = path.join(root, 'target.mp4');
  const linkPath = path.join(root, 'link.mp4');
  fs.mkdirSync(directoryPath);
  fs.writeFileSync(targetPath, 'media');
  fs.symlinkSync(targetPath, linkPath, 'file');

  try {
    await assert.rejects(stageSavedFileDeletion(directoryPath), /regular saved files/i);
    const staged = await stageSavedFileDeletion(linkPath);
    assert.equal(fs.existsSync(targetPath), true);
    assert.equal(fs.existsSync(linkPath), false);
    await staged.commit();
    assert.equal(fs.existsSync(targetPath), true);
    assert.equal(fs.existsSync(staged.stagedPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects relative file paths', async () => {
  await assert.rejects(stageSavedFileDeletion('clip.mp4'), TypeError);
});

test('validates persisted saved-download records and rejects NUL-containing paths', () => {
  const valid = {
    id: 'saved-1',
    filename: 'clip.mp4',
    filePath: path.join(path.sep, 'tmp', 'clip.mp4'),
    savedAt: new Date(0).toISOString()
  };

  assert.equal(isValidSavedDownloadEntry(valid), true);
  assert.equal(isValidSavedDownloadEntry({ ...valid, filePath: 'relative/clip.mp4' }), false);
  assert.equal(isValidSavedDownloadEntry({ ...valid, filePath: path.join(path.sep, 'tmp', 'clip.mp4\\0hidden') }), false);
  assert.equal(isValidSavedDownloadEntry({ ...valid, filePath: null }), false);
  assert.equal(isValidSavedDownloadEntry(null), false);
});
