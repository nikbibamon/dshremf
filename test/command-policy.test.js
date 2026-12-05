'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyzeCommand } = require('../lib/command-policy');

test('destructive commands are blocked', () => {
  for (const command of ['rm -rf /', 'rm -rf ~', 'mkfs.ext4 /dev/sda', 'dd if=/dev/zero of=/dev/sda']) {
    const decision = analyzeCommand(command);
    assert.equal(decision.ok, false, command);
    assert.equal(decision.denied, true, command);
  }
});

test('simple commands are allowed without approval', () => {
  const decision = analyzeCommand('echo hi');
  assert.equal(decision.ok, true);
  assert.equal(decision.requiresApproval, false);
});
