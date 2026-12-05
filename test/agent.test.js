'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseAction, runAgent } = require('../lib/agent');

const finish = answer => ({ content: JSON.stringify({ tool: 'finish', status: 'done', answer }), cost: { spent_usd: 0 } });

test('parseAction accepts plain JSON and fenced JSON, rejects prose', () => {
  assert.equal(parseAction('{"tool":"finish","answer":"ok"}').tool, 'finish');
  assert.equal(parseAction('```json\n{"tool":"finish","answer":"ok"}\n```').tool, 'finish');
  assert.equal(parseAction('plain answer'), null);
});

test('runAgent stops on finish and reports the model answer', async () => {
  const events = [];
  const result = await runAgent({
    goal: 'say ok',
    maxSteps: 3,
    budgetUsd: 1,
    ask: async () => finish('done'),
    tools: { execute: async () => ({ ok: true }) },
    onEvent: event => events.push(event.type)
  });
  assert.equal(result.status, 'done');
  assert.equal(result.text, 'done');
  assert.equal(result.steps, 1);
  assert.ok(events.includes('final'));
});

test('runAgent executes a tool once and keeps the bounded loop going', async () => {
  let calls = 0;
  const executed = [];
  const result = await runAgent({
    goal: 'read a file',
    maxSteps: 4,
    budgetUsd: 1,
    ask: async () => {
      calls += 1;
      if (calls === 1) return { content: JSON.stringify({ tool: 'read_file', path: 'a.txt' }), cost: { spent_usd: 0 } };
      return finish('read it');
    },
    tools: { execute: async action => { executed.push(action.tool); return { ok: true, text: 'x' }; } }
  });
  assert.deepEqual(executed, ['read_file']);
  assert.equal(result.status, 'done');
  assert.equal(result.steps, 2);
});

test('runAgent refuses to invent a final answer on an unknown tool action', async () => {
  const result = await runAgent({
    goal: 'x',
    maxSteps: 2,
    budgetUsd: 1,
    ask: async () => ({ content: 'not json at all', cost: { spent_usd: 0 } }),
    tools: { execute: async () => ({ ok: true }) }
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.partial, true);
});
