import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createSupabaseConnector, SupabaseConnectorError } from './supabase.js';

interface Task {
  id: string;
  owner_id: string;
  title: string;
  done: boolean;
}

// A deliberately small HTTP contract fixture, not a replacement for PostgREST
// or a test of actual database policies. The owner scope models RLS visibility.
function createFixture() {
  let records: Task[] = [
    { id: 'b', owner_id: 'a', title: 'Same', done: false },
    { id: 'a', owner_id: 'a', title: 'Same', done: false },
    { id: 'done', owner_id: 'a', title: 'Done', done: true },
    { id: 'private', owner_id: 'b', title: 'Private', done: false },
  ];
  let redirected = 0;
  let writes = 0;

  function send(
    res: ServerResponse,
    data: unknown,
    status = 200,
    headers = {},
  ) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(data));
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/capture') {
      redirected++;
      send(res, []);
      return;
    }
    expect(req.headers.apikey).toBe('synthetic-publishable');
    if (url.pathname === '/gateway/rest/v1/redirect_tasks') {
      res.writeHead(302, { Location: '/capture' });
      res.end();
      return;
    }
    if (url.pathname === '/gateway/rest/v1/failed_tasks') {
      send(
        res,
        { code: 'CUSTOM_SCOPE_EXPIRED', message: 'Authorization scope invalid' },
        416,
        { 'Content-Range': '*/4' },
      );
      return;
    }
    expect(url.pathname).toBe('/gateway/rest/v1/tasks');
    expect(url.searchParams.get('select')).toBe('*');
    const owner =
      req.headers.authorization === 'Bearer token-a'
        ? 'a'
        : req.headers.authorization === 'Bearer token-b'
          ? 'b'
          : null;
    const visible = records.filter((r) => r.owner_id === owner);
    const predicate = url.searchParams.get('and');
    const key = /^\(id\.eq\."([^"]+)"\)$/.exec(predicate ?? '')?.[1];

    if (req.method === 'GET') {
      expect(req.headers['accept-profile']).toBe('public');
      if (url.searchParams.has('offset')) {
        expect(req.headers.prefer).toBe('count=exact');
        expect(url.searchParams.get('order')).toBe('title.asc,id.asc');
        expect(predicate).toBe('(done.is.false)');
        const sorted = visible
          .filter((r) => !r.done)
          .sort(
            (a, b) =>
              a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
          );
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        const data = sorted.slice(offset, offset + limit);
        const outOfRange = offset > sorted.length;
        send(
          res,
          outOfRange
            ? { code: 'PGRST103', message: 'Requested range not satisfiable' }
            : data,
          outOfRange ? 416 : 200,
          {
            'Content-Range': data.length
              ? `${offset}-${offset + data.length - 1}/${sorted.length}`
              : `*/${sorted.length}`,
          },
        );
      } else {
        expect(key).toBeDefined();
        send(
          res,
          visible.filter((row) => row.id === key),
        );
      }
      return;
    }

    expect(req.headers['content-profile']).toBe('public');
    if (req.method !== 'POST') {
      expect(req.headers.prefer).toBe(
        'return=representation,handling=strict,max-affected=1',
      );
      expect(key).toBeDefined();
    }
    if (req.method === 'DELETE') {
      const row = visible.find((item) => item.id === key);
      if (row) {
        records = records.filter((item) => item.id !== key);
        writes++;
      }
      send(res, row ? [row] : []);
      return;
    }
    expect(req.headers['content-type']).toBe('application/json');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      title: string;
    };
    if (!owner || body.title === 'denied') {
      send(res, { code: '42501', message: 'permission denied' }, 403);
      return;
    }
    if (req.method === 'POST') {
      expect(req.headers.prefer).toBe('return=representation');
      const saved = {
        id: 'created',
        owner_id: owner,
        title: body.title.trim(),
        done: false,
      };
      records.push(saved);
      writes++;
      send(res, [saved], 201);
      return;
    }
    expect(req.method).toBe('PATCH');
    expect(Object.hasOwn(body, 'id')).toBe(false);
    const row = visible.find((item) => item.id === key);
    if (!row) {
      send(res, []);
      return;
    }
    Object.assign(row, { title: body.title.trim() });
    writes++;
    send(res, [row]);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      // Fail closed; do not let an unexpected mock shape look successful.
      send(res, { message: String(error) }, 500);
    });
  });
  return {
    server,
    records: () => structuredClone(records),
    writes: () => writes,
    redirected: () => redirected,
  };
}

it('uses real HTTP for scoped paging, CRUD, optimistic rejection and server-value reconciliation', async () => {
  const fixture = createFixture();
  const { server } = fixture;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    let token: string | null = 'token-a';
    const connector = createSupabaseConnector({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/gateway`,
      apiKey: 'synthetic-publishable',
      getAccessToken: () => token,
    });
    const tasks = connector.table<
      Task,
      string,
      Pick<Task, 'title'>,
      Partial<Pick<Task, 'title'>>
    >({
      table: 'tasks',
      primaryKey: 'id',
    });
    const query = {
      offset: 0,
      limit: 1,
      filters: [{ column: 'done', operator: 'is', value: false }],
      sort: [{ column: 'title', direction: 'asc' }],
    } as const;

    const first = await tasks.list(query);
    const second = await tasks.list({ ...query, offset: 1 });
    expect(first.data.map((row) => row.id)).toEqual(['a']);
    expect(second.data.map((row) => row.id)).toEqual(['b']);
    expect(first.total).toBe(2);
    expect(second.total).toBe(2);
    await expect(tasks.list({ ...query, offset: 4 })).resolves.toEqual({
      data: [],
      total: 2,
    });
    await expect(tasks.get('private')).resolves.toBeNull();
    await expect(
      tasks.update('private', { title: 'ignored' }),
    ).resolves.toBeNull();
    await expect(tasks.delete('private')).resolves.toBeNull();
    expect(fixture.writes()).toBe(0);
    const batch = {
      title: 'bad batch',
      toJSON: () => [{ title: 'One' }, { title: 'Two' }],
    };
    await expect(tasks.insert(batch)).rejects.toThrow(TypeError);
    const changedKey = {
      title: 'bad key',
      toJSON: () => ({ id: 'b', title: 'Changed' }),
    };
    await expect(tasks.update('a', changedKey)).rejects.toThrow(TypeError);
    expect(fixture.writes()).toBe(0);
    const original = await tasks.get('a');
    expect(original?.title).toBe('Same');
    let optimistic = { ...original!, title: 'denied' };
    const rejected = await tasks
      .update('a', { title: optimistic.title })
      .catch((error) => error);
    expect(rejected).toBeInstanceOf(SupabaseConnectorError);
    expect(rejected).toMatchObject({ status: 403, code: '42501' });
    // The host app must recover from an error, not treat it as an accepted edit.
    optimistic = (await tasks.get('a'))!;
    expect(optimistic.title).toBe('Same');
    expect(fixture.writes()).toBe(0);
    const accepted = await tasks.update('a', { title: '  Accepted  ' });
    expect(accepted?.title).toBe('Accepted');
    expect((await tasks.get('a'))?.title).toBe('Accepted');
    const inserted = await tasks.insert({ title: '  New  ' });
    expect(inserted).toEqual({
      id: 'created',
      owner_id: 'a',
      title: 'New',
      done: false,
    });
    expect(await tasks.delete(inserted.id)).toEqual(inserted);
    expect(await tasks.get(inserted.id)).toBeNull();
    expect(fixture.writes()).toBe(3);

    token = 'token-b';
    const otherScope = await tasks.list(query);
    expect(otherScope.data.map((row) => row.id)).toEqual(['private']);
    expect(otherScope.total).toBe(1);
    expect(await tasks.get('a')).toBeNull();
    token = null;
    expect(await tasks.list(query)).toEqual({ data: [], total: 0 });
    await expect(tasks.insert({ title: 'denied' })).rejects.toMatchObject({
      status: 403,
    });
    expect(fixture.records().find((r) => r.id === 'private')?.title).toBe(
      'Private',
    );
    expect(fixture.writes()).toBe(3);

    token = 'token-a';
    const redirect = connector.table<Task>({
      table: 'redirect_tasks',
      primaryKey: 'id',
    });
    await expect(redirect.get('a')).rejects.toThrow();
    await expect(redirect.update('a', { title: 'not sent' })).rejects.toThrow();
    expect(fixture.redirected()).toBe(0);
    expect(fixture.writes()).toBe(3);
    const failed = connector.table<Task>({
      table: 'failed_tasks',
      primaryKey: 'id',
    });
    await expect(failed.list({ offset: 5, limit: 2 })).rejects.toMatchObject({
      status: 416,
      code: 'CUSTOM_SCOPE_EXPIRED',
      message: 'Authorization scope invalid',
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
