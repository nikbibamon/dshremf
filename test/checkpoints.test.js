'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCheckpoints } = require('../lib/checkpoints');

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dshremf-rewind-'));
  const root = path.join(base, 'workspace');
  const state = path.join(base, 'state');
  fs.mkdirSync(root);
  const file = path.join(root, 'file.txt');
  return { root, state, file };
}

test('capture stores the previous bytes and restore writes them back', async () => {
  const { root, state, file } = fixture();
  fs.writeFileSync(file, 'original');
  const checkpoints = createCheckpoints(state);

  checkpoints.capture({ root, runId: 'run-1', step: 1, title: 'test', files: [{ absolute: file, content: 'edited' }] });
  fs.writeFileSync(file, 'edited');

  const runs = checkpoints.list(root);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].steps.map(step => step.step), [1]);
  assert.deepEqual(runs[0].steps[0].files, ['file.txt']);

  const result = await checkpoints.restore({
    root,
    runId: 'run-1',
    step: 1,
    inspect: async () => null,
    confirm: async () => true,
    applyBuffer: async () => {}
  });
  assert.equal(result.restored, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
});

test('a checksum mismatch blocks the restore instead of writing', async () => {
  const { root, state, file } = fixture();
  fs.writeFileSync(file, 'original');
  const checkpoints = createCheckpoints(state);
  checkpoints.capture({ root, runId: 'run-2', step: 1, files: [{ absolute: file, content: 'edited' }] });

  // Corrupt the stored record while keeping valid JSON.
  const recordDirectory = path.join(state, 'rewind-v1');
  const recordFile = fs.readdirSync(recordDirectory).find(name => name.endsWith('.json'));
  const record = JSON.parse(fs.readFileSync(path.join(recordDirectory, recordFile), 'utf8'));
  record.files[0].before = Buffer.from('tampered').toString('base64');
  fs.writeFileSync(path.join(recordDirectory, recordFile), JSON.stringify(record));

  await assert.rejects(
    () => checkpoints.restore({ root, runId: 'run-2', step: 1, inspect: async () => null, confirm: async () => true, applyBuffer: async () => {} }),
    /checksum/i
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
});
