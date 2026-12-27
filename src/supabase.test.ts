import { describe, expect, it, vi } from 'vitest';
import { createSupabaseConnector, SupabaseConnectorError } from './supabase.js';

interface Task {
  id: string;
  title: string;
  done: boolean;
}

const task: Task = { id: 'a', title: 'Review', done: false };

function setup(getAccessToken?: () => string | null | Promise<string | null>) {
  const request = vi.fn<typeof fetch>();
  const supabase = createSupabaseConnector({
    url: 'https://test.supabase.co/',
    apiKey: 'test-key',
    getAccessToken,
    fetch: request,
  });
  const tasks = supabase.table<
    Task,
    string,
    Pick<Task, 'title'>,
    Partial<Omit<Task, 'id'>>
  >({
    schema: 'app',
    table: 'tasks',
    primaryKey: 'id',
  });
  return { request, tasks };
}

describe('Supabase table connector', () => {
  it('requests a filtered, stably sorted page and refreshes the session token per call', async () => {
    let token: string | null = 'first';
    const { request, tasks } = setup(() => token);
    request.mockImplementation(async () =>
      Response.json([task], { headers: { 'Content-Range': '3-3/10' } }),
    );
    const signal = new AbortController().signal;
    const query = {
      offset: 3,
      limit: 1,
      sort: [{ column: 'title', direction: 'desc' }],
      filters: [
        { column: 'title', operator: 'eq', value: 'a,("b")\\c' },
        { column: 'done', operator: 'is', value: false },
      ],
    } as const;

    await expect(tasks.list(query, { signal })).resolves.toEqual({
      data: [task],
      total: 10,
    });
    const [target, init] = request.mock.calls[0];
    const url = new URL(String(target));
    expect(url.origin + url.pathname).toBe(
      'https://test.supabase.co/rest/v1/tasks',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      select: '*',
      offset: '3',
      limit: '1',
      order: 'title.desc,id.asc',
      and: '(title.eq."a,(\\"b\\")\\\\c",done.is.false)',
    });
    expect(init).toMatchObject({ signal, redirect: 'error' });
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer first');
    expect(headers.get('apikey')).toBe('test-key');
    expect(headers.get('Accept-Profile')).toBe('app');
    expect(headers.get('Prefer')).toBe('count=exact');
    token = 'second';
    await tasks.list(query);
    expect(
      new Headers(request.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer second');
    token = null;
    await tasks.list(query);
    expect(
      new Headers(request.mock.calls[2][1]?.headers).has('Authorization'),
    ).toBe(false);
  });

  it('handles an out-of-range page after a delete and rejects incomplete pages', async () => {
    const { request, tasks } = setup();
    request.mockResolvedValueOnce(
      Response.json(
        {},
        {
          status: 416,
          headers: { 'Content-Range': '*/4' },
        },
      ),
    );
    await expect(tasks.list({ offset: 5, limit: 2 })).resolves.toEqual({
      data: [],
      total: 4,
    });

    request.mockResolvedValueOnce(
      Response.json([], { headers: { 'Content-Range': '*/*' } }),
    );
    await expect(tasks.list({ offset: 0, limit: 10 })).rejects.toThrow(
      'exact total',
    );

    request.mockResolvedValueOnce(
      Response.json([task], { headers: { 'Content-Range': '0-0/5' } }),
    );
    await expect(tasks.list({ offset: 0, limit: 2 })).rejects.toThrow(
      'complete page',
    );
  });

  it('reads and mutates a single row, returning server values', async () => {
    const { request, tasks } = setup();
    const saved = { ...task, done: true };
    request
      .mockResolvedValueOnce(Response.json([task]))
      .mockResolvedValueOnce(Response.json([task], { status: 201 }))
      .mockResolvedValueOnce(Response.json([saved]))
      .mockResolvedValueOnce(Response.json([saved]))
      .mockResolvedValueOnce(Response.json([]));

    await expect(tasks.get('a')).resolves.toEqual(task);
    await expect(tasks.insert({ title: 'Review' })).resolves.toEqual(task);
    await expect(tasks.update('a', { done: true })).resolves.toEqual(saved);
    await expect(tasks.delete('a')).resolves.toEqual(saved);
    await expect(tasks.get('a')).resolves.toBeNull();

    const [get, insert, update, remove] = request.mock.calls;
    expect(new URL(String(get[0])).searchParams.get('and')).toBe('(id.eq."a")');
    expect(insert[1]).toMatchObject({
      method: 'POST',
      body: '{"title":"Review"}',
    });
    expect(update[1]).toMatchObject({ method: 'PATCH', body: '{"done":true}' });
    expect(remove[1]).toMatchObject({ method: 'DELETE' });
    for (const [url, init] of [update, remove]) {
      expect(new URL(String(url)).searchParams.get('and')).toBe('(id.eq."a")');
      const headers = new Headers(init?.headers);
      expect(headers.get('Content-Profile')).toBe('app');
      expect(headers.get('Prefer')).toBe(
        'return=representation,handling=strict,max-affected=1',
      );
    }
  });

  it('rejects invalid input and aborts while resolving credentials before making a request', async () => {
    const abort = new AbortController();
    const { request, tasks } = setup(() => {
      abort.abort();
      return 'token';
    });
    await expect(tasks.list({ offset: -1, limit: 10 })).rejects.toThrow(
      RangeError,
    );
    await expect(tasks.update('a', {})).rejects.toThrow(
      'Updates require values',
    );
    await expect(
      tasks.get('a', { signal: abort.signal }),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves server error status and code for app error handling', async () => {
    const { request, tasks } = setup();
    request.mockResolvedValueOnce(
      Response.json(
        {
          code: '42501',
          message: 'permission denied',
        },
        { status: 403 },
      ),
    );
    const error = tasks.delete('a');
    await expect(error).rejects.toBeInstanceOf(SupabaseConnectorError);
    await expect(error).rejects.toMatchObject({
      status: 403,
      code: '42501',
      message: 'permission denied',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('text filters', () => {
  it('encodes wildcard patterns and literal text in the shared AND expression', async () => {
    const { request, tasks } = setup();
    request.mockResolvedValue(
      Response.json([], {
        headers: { 'Content-Range': '*/0' },
      }),
    );
    const literal = ' a*"\\%_,()&+東京 ';
    await tasks.list({
      offset: 0,
      limit: 10,
      filters: [
        { column: 'title', operator: 'ilike', value: 'A*_+&' },
        {
          column: 'title',
          operator: 'contains',
          value: literal,
          caseSensitive: false,
        },
        { column: 'done', operator: 'is', value: null },
      ],
    });

    const url = new URL(String(request.mock.calls[0][0]));
    expect(url.searchParams.get('and')).toBe(
      String.raw`(title.ilike."A*_+&",title.imatch." a\\*\"\\\\%_,\\(\\)&\\+東京 ",done.is.null)`,
    );
    expect(url.search).toContain('%2B%26');
    expect(url.search).toContain('%E6%9D%B1%E4%BA%AC');
    expect([...url.searchParams.keys()]).toEqual([
      'select',
      'offset',
      'limit',
      'order',
      'and',
    ]);
  });

  it.each([
    { column: 'title,done', operator: 'like', value: '*' },
    { column: 'title', operator: 'match', value: '.*' },
    { column: 'title', operator: 'contains', value: null },
    { column: 'title', operator: 'startsWith', value: false },
    { column: 'title', operator: 'ilike', value: 42 },
    {
      column: 'title',
      operator: 'endsWith',
      value: 'a',
      caseSensitive: 'false',
    },
    { column: 'title', operator: 'contains', value: 'a\u0000' },
    { column: 'title', operator: 'like', value: '\uD800' },
    { column: 'title', operator: 'eq', value: NaN },
    { column: 'done', operator: 'is', value: 'null' },
  ])(
    'rejects invalid filters before token resolution or fetch (%j)',
    async (filter) => {
      const token = vi.fn(() => 'token');
      const { request, tasks } = setup(token);
      await expect(
        tasks.list({
          offset: 0,
          limit: 10,
          filters: [filter as never],
        }),
      ).rejects.toThrow(TypeError);
      expect(token).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['PGRST100', 'failed to parse logic tree', 'require PostgREST 10 or later'],
    [undefined, 'failed to parse logic tree', 'require PostgREST 10 or later'],
    [
      '0A000',
      'nondeterministic collation',
      'does not support this literal text query',
    ],
  ])(
    'reports unsupported literal filtering (%s) without retrying',
    async (code, backendMessage, message) => {
      const { request, tasks } = setup();
      request.mockResolvedValue(
        Response.json(
          {
            code,
            message: backendMessage,
          },
          { status: 400 },
        ),
      );
      const error = tasks.list({
        offset: 0,
        limit: 10,
        filters: [{ column: 'title', operator: 'contains', value: '*' }],
      });
      await expect(error).rejects.toBeInstanceOf(SupabaseConnectorError);
      await expect(error).rejects.toMatchObject({
        status: 400,
        code,
        message: expect.stringContaining(message),
      });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it('cancels a pattern search before token resolution and during fetch', async () => {
    const token = vi.fn(() => 'token');
    const { request, tasks } = setup(token);
    const query = {
      offset: 0,
      limit: 10,
      filters: [{ column: 'title', operator: 'contains', value: '*' }],
    } as const;

    const before = new AbortController();
    before.abort();
    await expect(
      tasks.list(query, { signal: before.signal }),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(token).not.toHaveBeenCalled();

    const during = new AbortController();
    const started = Promise.withResolvers<void>();
    request.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
          started.resolve();
        }),
    );
    const pending = tasks.list(query, { signal: during.signal });
    await started.promise;
    during.abort();
    await expect(pending).rejects.toHaveProperty('name', 'AbortError');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
