'use strict';

// Direct, local-first provider access. Every request goes from this editor to the
// provider the user configured; there is no intermediary service, account or
// token. Keys live in VS Code SecretStorage and are never written to settings,
// logs or workspace files.

const DEFAULTS = Object.freeze({
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2:3b' },
  custom: { baseUrl: '', model: '' }
});

const PROVIDERS = Object.keys(DEFAULTS);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

class ProviderError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new ProviderError('missing_base_url', 'Set dshremf.baseUrl for the custom provider.');
  let parsed;
  try { parsed = new URL(raw); } catch { throw new ProviderError('bad_base_url', 'The provider base URL is not a valid URL.'); }
  const local = LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
    throw new ProviderError('bad_base_url', 'The provider base URL must use https (http is allowed only for localhost).');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ProviderError('bad_base_url', 'The provider base URL cannot contain credentials, a query or a fragment.');
  }
  return parsed.toString().replace(/\/$/, '');
}

function resolveTarget({ provider, model, baseUrl } = {}) {
  const name = PROVIDERS.includes(provider) ? provider : 'openrouter';
  const defaults = DEFAULTS[name];
  const resolvedBase = name === 'custom' ? normalizeBaseUrl(baseUrl) : defaults.baseUrl;
  const resolvedModel = (typeof model === 'string' && model.trim()) || defaults.model;
  if (!resolvedModel) throw new ProviderError('missing_model', 'Set dshremf.model for the custom provider.');
  return { provider: name, baseUrl: resolvedBase, model: resolvedModel };
}

async function readBounded(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new ProviderError('oversized', 'The provider response exceeded 2 MiB.');
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ProviderError('oversized', 'The provider response exceeded 2 MiB.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks, size).toString('utf8');
  if (!text) return null;
  try { return JSON.parse(text); } catch { throw new ProviderError('invalid_json', 'The provider returned invalid JSON.'); }
}

function contentOf(payload) {
  const message = payload?.choices?.[0]?.message;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '').join('');
  }
  return '';
}

function httpError(status, body) {
  const server = typeof body?.error?.message === 'string' ? body.error.message.slice(0, 300) : '';
  if (status === 401 || status === 403) return new ProviderError('auth_failed', 'The provider rejected the API key. Check the key for this provider.', status);
  if (status === 402) return new ProviderError('insufficient_credit', 'The provider account has no credit for this request.', status);
  if (status === 404) return new ProviderError('model_not_found', server || 'The provider has no such model or endpoint.', status);
  if (status === 429) return new ProviderError('rate_limited', 'The provider rate limit was reached. No automatic retry was made.', status);
  if (status >= 500) return new ProviderError('provider_unavailable', server || `The provider returned HTTP ${status}.`, status);
  return new ProviderError('bad_request', server || `The provider returned HTTP ${status}.`, status);
}

async function complete({
  target,
  apiKey,
  messages,
  maxTokens = 2048,
  temperature = 0.2,
  signal,
  fetchImpl = globalThis.fetch,
  timeoutMs = 180000
} = {}) {
  if (!target?.baseUrl) throw new ProviderError('missing_base_url', 'No provider is configured.');
  if (!Array.isArray(messages) || !messages.length) throw new ProviderError('invalid_messages', 'A conversation is required.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const relay = () => controller.abort();
  if (signal) { if (signal.aborted) relay(); else signal.addEventListener('abort', relay, { once: true }); }
  let response;
  try {
    response = await fetchImpl(target.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({ model: target.model, messages, max_tokens: maxTokens, temperature, stream: false }),
      signal: controller.signal,
      redirect: 'error'
    });
  } catch (error) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
    if (signal?.aborted) throw new ProviderError('interrupted', 'The request was cancelled.');
    if (controller.signal.aborted) throw new ProviderError('timeout', `The provider did not answer within ${Math.round(timeoutMs / 1000)} s.`);
    throw new ProviderError('unreachable', 'Could not reach the provider. Check the base URL and network.');
  }
  try {
    if (!response.ok) throw httpError(response.status, await readBounded(response).catch(() => null));
    const payload = await readBounded(response);
    const content = contentOf(payload);
    if (!content.trim()) throw new ProviderError('no_output', 'The provider returned no assistant text.');
    return {
      content,
      model: typeof payload?.model === 'string' ? payload.model : target.model,
      usage: payload?.usage ?? null
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}

async function listModels({ target, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (!target?.baseUrl) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(target.baseUrl + '/models', {
      method: 'GET',
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal,
      redirect: 'error'
    });
    if (!response.ok) return [];
    const payload = await readBounded(response).catch(() => null);
    return Array.isArray(payload?.data)
      ? payload.data.map(item => typeof item?.id === 'string' ? item.id : '').filter(Boolean).slice(0, 500)
      : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { DEFAULTS, PROVIDERS, MAX_RESPONSE_BYTES, ProviderError, normalizeBaseUrl, resolveTarget, complete, listModels };
