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
        { code: 'PGRST103', message: 'Requested range not satisfiable' },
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

describe('Response and write integrity', () => {
  it('rejects a response for the wrong offset even when it has the expected row count', async () => {
    const { request, tasks } = setup();
    request.mockResolvedValueOnce(
      Response.json([task], { headers: { 'Content-Range': '0-0/5' } }),
    );
    await expect(tasks.list({ offset: 3, limit: 1 })).rejects.toThrow(
      'complete page',
    );
  });

  it('requires an exact nonempty range and accepts a short final or empty page', async () => {
    const { request, tasks } = setup();
    request
      .mockResolvedValueOnce(
        Response.json([task], { headers: { 'Content-Range': '*/5' } }),
      )
      .mockResolvedValueOnce(
        Response.json([task], { headers: { 'Content-Range': '4-5/5' } }),
      )
      .mockResolvedValueOnce(
        Response.json([task], { headers: { 'Content-Range': '4-4/5' } }),
      )
      .mockResolvedValueOnce(
        Response.json([], { headers: { 'Content-Range': '*/0' } }),
      );
    const last = { offset: 4, limit: 2 };
    await expect(tasks.list(last)).rejects.toThrow('complete page');
    await expect(tasks.list(last)).rejects.toThrow('complete page');
    await expect(tasks.list(last)).resolves.toEqual({ data: [task], total: 5 });
    await expect(tasks.list({ offset: 0, limit: 2 })).resolves.toEqual({
      data: [],
      total: 0,
    });
  });

  it('rejects an empty serialized patch or a serialized primary-key change before requests', async () => {
    const { request, tasks } = setup();
    request.mockImplementation(async () => Response.json([task]));
    await expect(tasks.update('a', { title: undefined })).rejects.toThrow(
      'Updates require values',
    );
    const custom = {
      title: 'Review',
      toJSON: () => ({ id: 'b', title: 'Review' }),
    };
    await expect(tasks.update('a', custom)).rejects.toThrow(
      'must preserve the primary key',
    );
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects an object serialized as a batch, null or undefined and serializes valid writes once', async () => {
    const { request, tasks } = setup();
    request.mockImplementation(async () => Response.json([task]));
    for (const serialized of [
      [{ title: 'One' }, { title: 'Two' }],
      null,
      undefined,
    ]) {
      const values = { title: 'Review', toJSON: () => serialized };
      await expect(tasks.insert(values)).rejects.toThrow(
        'Expected values for one table row',
      );
    }
    expect(request).not.toHaveBeenCalled();
    const toJSON = vi.fn(() => ({ title: 'Review' }));
    await expect(
      tasks.insert({ title: 'Review', toJSON } as Pick<Task, 'title'>),
    ).resolves.toEqual(task);
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.body).toBe('{"title":"Review"}');
  });
});

describe('Exact empty and invalid pages', () => {
  it('accepts empty results but rejects contradictory empty metadata and malformed totals', async () => {
    const { request, tasks } = setup();
    request
      .mockResolvedValueOnce(
        Response.json([], { status: 206, headers: { 'Content-Range': '*/4' } }),
      )
      .mockResolvedValueOnce(
        Response.json([], { headers: { 'Content-Range': '3-3/4' } }),
      )
      .mockResolvedValueOnce(
        Response.json([], {
          headers: { 'Content-Range': '*/9007199254740992' },
        }),
      )
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json([], { headers: { 'Content-Range': 'bad/4' } }),
      )
      .mockResolvedValueOnce(
        Response.json([], { headers: { 'Content-Range': '5-4/5' } }),
      );
    const query = { offset: 4, limit: 2 };
    await expect(tasks.list(query)).resolves.toEqual({ data: [], total: 4 });
    for (let i = 0; i < 5; i++) {
      await expect(tasks.list(query)).rejects.toThrow('complete page');
    }
  });

  it('does not convert a contradictory 416 response into a successful page', async () => {
    const { request, tasks } = setup();
    request
      .mockResolvedValueOnce(
        Response.json(
          { code: 'PGRST103' },
          {
            status: 416,
            headers: { 'Content-Range': '0-0/4' },
          },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { code: 'PGRST103' },
          {
            status: 416,
            headers: { 'Content-Range': '*/4' },
          },
        ),
      );
    await expect(tasks.list({ offset: 5, limit: 1 })).rejects.toMatchObject({
      status: 416,
      code: 'PGRST103',
    });
    await expect(tasks.list({ offset: 2, limit: 1 })).rejects.toMatchObject({
      status: 416,
      code: 'PGRST103',
    });
  });
});

describe('Out-of-range HTTP error provenance', () => {
  it('only treats a genuine range error as an empty page and consumes the error body', async () => {
    const { request, tasks } = setup();
    const headers = { 'Content-Range': '*/4' };
    const rangeError = Response.json(
      { code: 'PGRST103', message: 'Requested range not satisfiable' },
      { status: 416, headers },
    );
    request
      .mockResolvedValueOnce(rangeError)
      .mockResolvedValueOnce(
        Response.json(
          { code: 'CUSTOM_SCOPE_EXPIRED', message: 'Authorization scope invalid' },
          { status: 416, headers },
        ),
      )
      .mockResolvedValueOnce(
        new Response('gateway failure', { status: 416, headers }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { code: 'PGRST103', message: 'Internal server error' },
          { status: 500, headers },
        ),
      );
    const query = { offset: 5, limit: 2 };
    await expect(tasks.list(query)).resolves.toEqual({ data: [], total: 4 });
    expect(rangeError.bodyUsed).toBe(true);
    await expect(tasks.list(query)).rejects.toMatchObject({
      status: 416,
      code: 'CUSTOM_SCOPE_EXPIRED',
      message: 'Authorization scope invalid',
    });
    await expect(tasks.list(query)).rejects.toMatchObject({ status: 416 });
    await expect(tasks.list(query)).rejects.toMatchObject({ status: 500, code: 'PGRST103' });
  });
});
