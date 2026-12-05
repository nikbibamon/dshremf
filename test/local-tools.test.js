'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createTools, safePath } = require('../lib/local-tools');

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dshremf-tools-'));
  return root;
}

test('safePath keeps paths inside the workspace and refuses traversal', () => {
  const root = workspace();
  assert.equal(safePath(root, 'src/app.js'), path.join(root, 'src/app.js'));
  assert.throws(() => safePath(root, '../outside.txt'), /outside|workspace|excluded/i);
});

test('write_file asks for confirmation and captures the previous content first', async () => {
  const root = workspace();
  fs.writeFileSync(path.join(root, 'file.txt'), 'before');
  const events = [];
  const tools = createTools({
    root,
    confirmWrite: async request => { events.push(['confirm', request.path]); return true; },
    beforeWrite: ({ absolute, content }) => { events.push(['before', path.basename(absolute), content]); }
  });
  const result = await tools.execute({ tool: 'write_file', path: 'file.txt', content: 'after' });
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'after');
  assert.deepEqual(events[0], ['confirm', 'file.txt']);
  assert.deepEqual(events[1], ['before', 'file.txt', 'after']);
});

test('a refused write leaves the file untouched', async () => {
  const root = workspace();
  fs.writeFileSync(path.join(root, 'file.txt'), 'before');
  const tools = createTools({ root, confirmWrite: async () => false });
  const result = await tools.execute({ tool: 'write_file', path: 'file.txt', content: 'after' });
  assert.equal(result.refused, true);
  assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'before');
});

test('destructive commands are refused before a shell starts', async () => {
  const root = workspace();
  let ran = false;
  const tools = createTools({
    root,
    confirmRun: async () => { ran = true; return true; },
    allowShell: false
  });
  await assert.rejects(
    () => tools.execute({ tool: 'run_command', command: 'rm -rf /' }),
    /blocked|refus|denied/i
  );
  assert.equal(ran, false);
});
