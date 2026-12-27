import { createHmac } from 'node:crypto';
import { createServer, request } from 'node:http';

export function userToken(tenant) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = part({ role: 'connector_user', sub: tenant });
  const input = `${part({ alg: 'HS256', typ: 'JWT' })}.${claims}`;
  const signature = createHmac(
    'sha256',
    'local-fixture-only-unused-outside-integration-tests',
  )
    .update(input)
    .digest('base64url');
  return `${input}.${signature}`;
}

export async function startGateway() {
  const upstream = new URL(
    process.env.POSTGREST_URL ?? 'http://127.0.0.1:35431',
  );
  if (upstream.origin !== `http://127.0.0.1:${upstream.port}`) {
    throw new Error('Use an isolated local PostgREST server on 127.0.0.1.');
  }

  // Supply the Supabase gateway path prefix and leave query parameters intact.
  const server = createServer((incoming, outgoing) => {
    const path = incoming.url ?? '';
    if (!path.startsWith('/rest/v1/')) {
      outgoing.writeHead(404).end();
      return;
    }
    const proxy = request(
      upstream,
      {
        method: incoming.method,
        path: path.slice('/rest/v1'.length),
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode, response.headers);
        response.pipe(outgoing);
      },
    );
    proxy.on('error', () => outgoing.writeHead(502).end());
    outgoing.on('close', () => proxy.destroy());
    incoming.pipe(proxy);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}
