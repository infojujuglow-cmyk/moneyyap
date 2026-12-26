import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY = 'synthetic-test-key';
process.env.MCP_PUBLIC_URL = 'http://localhost:3001';
const { app, handler } = await import('../mcp/server.mjs');
const listener = app.listen(0, '127.0.0.1');
await new Promise((resolve) => listener.once('listening', resolve));
const origin = `http://127.0.0.1:${listener.address().port}`;

try {
  const health = await fetch(`${origin}/health`, { headers: { Host: 'healthcheck.railway.app' } });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');

  const metadata = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(metadata.status, 200);
  const discovery = await metadata.json();
  assert.equal(discovery.resource, 'http://localhost:3001/mcp');
  assert.deepEqual(discovery.authorization_servers, ['https://example.supabase.co/auth/v1']);
  assert.equal('scopes_supported' in discovery, false);

  const denied = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate') || '', /resource_metadata=/);
  console.log('MCP HTTP: health, discovery, and unauthenticated denial passed');
} finally {
  await handler.close();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
}
