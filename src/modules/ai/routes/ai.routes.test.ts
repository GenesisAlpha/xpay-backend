import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';

import routes from './ai.routes';

const environmentKeys = [
  'XPIA_ENABLED',
  'OPENROUTER_API_KEY',
  'OPENROUTER_MODEL',
  'OPENROUTER_FALLBACK_MODELS'
] as const;

test('XpIA status and chat contract', async t => {
  const original = environmentKeys.map(key => [key, process.env[key]] as const);
  for (const key of environmentKeys) delete process.env[key];

  const app = express();
  app.use(express.json());
  app.use('/api/v1/ai', routes);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });

  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const api = `http://127.0.0.1:${address.port}/api/v1/ai`;

  const httpFetch = fetch;
  const statusRequest = () => httpFetch(`${api}/status`);
  const chatRequest = (body: unknown) => httpFetch(`${api}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const request = {
    messages: [{ role: 'user', content: 'How do I get started?' }],
    locale: 'pt-BR',
    context: { page: 'private-page', storeId: 'private-store', merchantAuthenticated: true }
  };

  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected provider request');
  });

  await t.test('defaults to disabled even with provider settings', async () => {
    process.env.OPENROUTER_API_KEY = 'test-placeholder';
    process.env.OPENROUTER_MODEL = 'test-model';

    const status = await statusRequest();
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await status.json()).data, {
      name: 'XpIA', enabled: false, configured: true, available: false
    });

    const response = await chatRequest(request);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'XPIA_DISABLED');
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test('reports missing provider settings without an outbound request', async () => {
    process.env.XPIA_ENABLED = 'true';
    process.env.OPENROUTER_API_KEY = '  ';

    assert.deepEqual((await (await statusRequest()).json()).data, {
      name: 'XpIA', enabled: true, configured: false, available: false
    });

    const response = await chatRequest(request);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'XPIA_UNCONFIGURED');
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test('validates messages before contacting the provider', async () => {
    process.env.OPENROUTER_API_KEY = 'test-placeholder';
    process.env.OPENROUTER_FALLBACK_MODELS = 'fallback-model';
    delete process.env.OPENROUTER_MODEL;

    assert.deepEqual((await (await statusRequest()).json()).data, {
      name: 'XpIA', enabled: true, configured: true, available: true
    });

    const response = await chatRequest({ messages: [{ role: 'user', content: { text: 'invalid' } }] });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_MESSAGES');
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test('returns a provider reply without forwarding tenant metadata', async () => {
    upstream.mock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, 'fallback-model');
      assert.equal(body.user, undefined);
      assert.match(body.messages[0].content, /Idioma solicitado: pt$/);
      assert.doesNotMatch(String(init?.body), /private-page|private-store|merchantAuthenticated/);
      assert.deepEqual(body.messages.slice(1), request.messages);
      return Response.json({
        id: 'response-id',
        choices: [{ message: { content: 'Use a test Store.' } }]
      });
    });

    const response = await chatRequest(request);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.response, 'Use a test Store.');
    assert.equal(upstream.mock.callCount(), 1);
  });

  await t.test('keeps the upstream response body out of logs and API errors', async () => {
    upstream.mock.mockImplementation(async () => Response.json({
      error: { message: 'provider-private-marker' }
    }, { status: 403 }));

    const errorLog = t.mock.method(console, 'error', () => {});
    const response = await chatRequest(request);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /provider-private-marker/);
    assert.doesNotMatch(JSON.stringify(errorLog.mock.calls.map(call => call.arguments)), /provider-private-marker/);
    assert.equal(upstream.mock.callCount(), 2);
  });
});
