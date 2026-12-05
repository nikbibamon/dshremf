'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULTS, ProviderError, normalizeBaseUrl, resolveTarget, complete } = require('../lib/providers');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('resolveTarget uses provider defaults and honours overrides', () => {
  assert.equal(resolveTarget({ provider: 'openrouter' }).model, DEFAULTS.openrouter.model);
  assert.equal(resolveTarget({ provider: 'deepseek' }).baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(resolveTarget({ provider: 'ollama' }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(resolveTarget({ provider: 'deepseek', model: 'deepseek-reasoner' }).model, 'deepseek-reasoner');
});

test('custom provider requires an explicit https base URL', () => {
  assert.throws(() => resolveTarget({ provider: 'custom', model: 'x' }), /baseurl/i);
  assert.throws(() => normalizeBaseUrl('http://example.com/v1'), /https/);
  assert.equal(normalizeBaseUrl('https://example.com/v1/'), 'https://example.com/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1');
});

test('complete posts an OpenAI-compatible request and returns the message', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return jsonResponse({ model: 'served-model', choices: [{ message: { content: 'hello' } }], usage: { total_tokens: 3 } });
  };
  const answer = await complete({
    target: resolveTarget({ provider: 'deepseek' }),
    apiKey: 'test-key',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl
  });
  assert.equal(seen.url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.authorization, 'Bearer test-key');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'deepseek-chat');
  assert.equal(body.stream, false);
  assert.equal(answer.content, 'hello');
  assert.equal(answer.model, 'served-model');
});

test('complete joins array content parts and omits the auth header for local models', async () => {
  let headers;
  const fetchImpl = async (_url, init) => {
    headers = init.headers;
    return jsonResponse({ choices: [{ message: { content: [{ text: 'a' }, { text: 'b' }] } }] });
  };
  const answer = await complete({ target: resolveTarget({ provider: 'ollama' }), apiKey: '', messages: [{ role: 'user', content: 'hi' }], fetchImpl });
  assert.equal(headers.authorization, undefined);
  assert.equal(answer.content, 'ab');
});

test('provider failures are mapped without leaking the raw body', async () => {
  const fetchImpl = async () => jsonResponse({ error: { message: 'secret provider detail' } }, 401);
  await assert.rejects(
    () => complete({ target: resolveTarget({ provider: 'deepseek' }), apiKey: 'bad', messages: [{ role: 'user', content: 'hi' }], fetchImpl }),
    error => error instanceof ProviderError && error.code === 'auth_failed' && !/secret provider detail/.test(error.message)
  );
});

test('empty content is reported instead of returned', async () => {
  const fetchImpl = async () => jsonResponse({ choices: [{ message: { content: '   ' } }] });
  await assert.rejects(
    () => complete({ target: resolveTarget({ provider: 'deepseek' }), apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], fetchImpl }),
    /no assistant text/
  );
});
