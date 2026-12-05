export const VERSION = '0.1.0';
export const PROTOCOL = '2025-06-18';
export class SetupError extends Error {}
export function endpointUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new SetupError('Provide a valid --endpoint URL from your MCP Bootstrap backend.'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
    throw new SetupError('Endpoint must use HTTPS (HTTP is allowed only on loopback), without credentials, query or fragment.');
  return url.href;
}
export function validKey(key: string): string {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,512}$/.test(key)) throw new SetupError('API key is missing or malformed. Use the key from the selected backend.');
  return key;
}
async function rpc(endpoint: string, key: string | undefined, id: number | undefined, method: string, params: unknown): Promise<any> {
  try {
    const response = await fetch(endpoint, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL, ...(key ? {authorization: `Bearer ${key}`} : {})},
      body: JSON.stringify({jsonrpc: '2.0', id, method, params})});
    if (response.status === 401 || response.status === 403) return {error: {code: -32001}};
    if (!response.ok) throw new SetupError(response.status === 429 ? 'Backend rate limit reached. Retry later.' : 'Backend returned an HTTP error.');
    if (response.headers.has('mcp-session-id')) throw new SetupError('Stateful MCP sessions are not supported by this diagnostic.');
    if (id === undefined) { await response.body?.cancel(); return {}; }
    const reader = response.body?.getReader();
    if (!reader) throw new SetupError('Backend returned an empty response.');
    let size = 0; const chunks: Uint8Array[] = [];
    try { for (;;) { const item = await reader.read(); if (item.done) break;
      size += item.value.length; if (size > 512_000) { await reader.cancel(); throw new SetupError('Backend response exceeded the size limit.'); }
      chunks.push(item.value);
    } } finally { reader.releaseLock(); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body?.jsonrpc !== '2.0' || body.id !== id) throw new SetupError('Backend returned an invalid MCP response.');
    return body;
  } catch (error) {
    if (error instanceof SetupError) throw error;
    // Never expose URLs, headers, remote error text or arbitrary response content.
    throw new SetupError('Could not reach a compatible MCP endpoint. Check the URL, network and server configuration.');
  }
}
export async function checkConnection(endpoint: string, key: string) {
  endpoint = endpointUrl(endpoint); validKey(key);
  const initialized = await rpc(endpoint, key, 1, 'initialize', {protocolVersion: PROTOCOL, capabilities: {}, clientInfo: {name: 'mcp_bootstrap-cli', version: VERSION}});
  if (initialized.error || initialized.result?.protocolVersion !== PROTOCOL) throw new SetupError('Backend initialization failed or uses an unsupported protocol.');
  await rpc(endpoint, key, undefined, 'notifications/initialized', {});
  const discovered = await rpc(endpoint, key, 2, 'tools/list', {});
  if (discovered.error || !Array.isArray(discovered.result?.tools))
    throw new SetupError('Authenticated tool discovery failed. Check the selected backend.');
  const denied = await rpc(endpoint, undefined, 3, 'tools/list', {});
  if (denied.error?.code !== -32001) throw new SetupError('Endpoint must reject anonymous tool discovery.');
  return {authenticated: true as const, protocol: PROTOCOL, proxyAvailable: false as const};
}
