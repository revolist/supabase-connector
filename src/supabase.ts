import {
  addFilters,
  addPage,
  checkIdentifier,
  readPageRange,
} from './postgrest-query.js';
import type {
  ConnectorRequestOptions,
  TableColumn,
  TableConnector,
  TableKey,
  TableQuery,
} from './table.js';

export interface SupabaseConnectorOptions {
  /** Supabase project URL, including any self-hosted gateway path prefix. */
  url: string;
  /** Use a publishable or legacy anon key in browser code. */
  apiKey: string;
  /** Resolve the current user's JWT for each request. */
  getAccessToken?: (
    signal?: AbortSignal,
  ) => string | null | Promise<string | null>;
  fetch?: typeof globalThis.fetch;
}

export interface SupabaseTableOptions<Row> {
  table: string;
  schema?: string;
  /** A unique, non-null database column, normally the table's primary key. */
  primaryKey: TableColumn<Row>;
}

export class SupabaseConnectorError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'SupabaseConnectorError';
  }
}

async function responseError(response: Response) {
  const body: unknown = await response.json().catch(() => undefined);
  const fields = body as { message?: unknown; code?: unknown } | undefined;
  const message = fields?.message;
  const code = fields?.code;
  return new SupabaseConnectorError(
    typeof message === 'string'
      ? message
      : `Supabase Data API request failed (${response.status}).`,
    response.status,
    typeof code === 'string' ? code : undefined,
  );
}

async function readRows<Row>(response: Response): Promise<Row[]> {
  const body: unknown = await response.json();
  if (
    !Array.isArray(body) ||
    body.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
  ) {
    throw new SupabaseConnectorError(
      'Supabase returned an invalid row response.',
      response.status,
    );
  }
  return body;
}

function readOne<Row>(rows: Row[]): Row | null {
  if (rows.length > 1) {
    throw new Error('Expected at most one row for the configured primary key.');
  }
  return rows[0] ?? null;
}

function checkValues(values: unknown): asserts values is object {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new TypeError('Expected values for one table row.');
  }
}

function checkUpdateValues(values: object, primaryKey: string): void {
  if (Object.hasOwn(values, primaryKey) || !Object.keys(values).length) {
    throw new TypeError(
      'Updates require values and must preserve the primary key.',
    );
  }
}

/** Validate the actual wire payload, not just the input before serialization. */
function serializeValues(values: unknown, primaryKey?: string): string {
  checkValues(values);
  if (primaryKey !== undefined) {
    checkUpdateValues(values, primaryKey);
  }
  const body = JSON.stringify(values);
  // A custom toJSON may turn one object into a batch (or change its key).
  const serialized: unknown = body === undefined ? undefined : JSON.parse(body);
  checkValues(serialized);
  if (primaryKey !== undefined) {
    checkUpdateValues(serialized, primaryKey);
  }
  return body;
}

function createRestUrl(input: string): URL {
  const url = new URL(input);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const validProtocol =
    url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (
    !validProtocol ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new TypeError(
      'Expected a Supabase HTTPS project URL or a local development URL.',
    );
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/rest/v1/`;
  return url;
}

/** Connect to tables exposed by the Supabase Data API. Auth sessions belong to the host app. */
export function createSupabaseConnector(options: SupabaseConnectorOptions) {
  const base = createRestUrl(options.url);
  const { apiKey, getAccessToken, fetch: fetchOverride } = options;
  if (!apiKey?.trim()) {
    throw new TypeError('A Supabase API key is required.');
  }

  return {
    table<
      Row extends object,
      Key extends TableKey = TableKey,
      Insert extends object = Partial<Row>,
      Update extends object = Partial<Row>,
    >(
      table: SupabaseTableOptions<Row>,
    ): TableConnector<Row, Key, Insert, Update> {
      return createTable<Row, Key, Insert, Update>(
        base,
        { apiKey, getAccessToken, fetch: fetchOverride },
        table,
      );
    },
  };
}

function createTable<
  Row extends object,
  Key extends TableKey,
  Insert extends object,
  Update extends object,
>(
  base: URL,
  credentials: Omit<SupabaseConnectorOptions, 'url'>,
  { table, schema = 'public', primaryKey }: SupabaseTableOptions<Row>,
): TableConnector<Row, Key, Insert, Update> {
  checkIdentifier(table);
  checkIdentifier(schema);
  checkIdentifier(primaryKey);
  const endpoint = new URL(table, base);
  endpoint.searchParams.set('select', '*');

  function keyUrl(key: Key): URL {
    if (typeof key !== 'string' && !Number.isFinite(key)) {
      throw new TypeError('Expected a string or finite numeric primary key.');
    }
    const url = new URL(endpoint);
    addFilters(url, [{ column: primaryKey, operator: 'eq', value: key }]);
    return url;
  }

  const request = createRequest(credentials, schema);

  return {
    list(query, options) {
      return requestPage<Row>(
        request,
        endpoint,
        primaryKey,
        query,
        options?.signal,
      );
    },
    async get(key, options) {
      const url = keyUrl(key);
      const response = await request(url, { signal: options?.signal });
      if (!response.ok) {
        throw await responseError(response);
      }
      return readOne(await readRows<Row>(response));
    },
    ...createTableWrites<Row, Key, Insert, Update>({
      endpoint,
      primaryKey,
      keyUrl,
      request,
    }),
  };
}

function createTableWrites<
  Row extends object,
  Key extends TableKey,
  Insert extends object,
  Update extends object,
>({
  endpoint,
  primaryKey,
  keyUrl,
  request,
}: {
  endpoint: URL;
  primaryKey: string;
  keyUrl: (key: Key) => URL;
  request: ReturnType<typeof createRequest>;
}): Pick<
  TableConnector<Row, Key, Insert, Update>,
  'insert' | 'update' | 'delete'
> {
  return {
    async insert(values, options) {
      const body = serializeValues(values);
      const row = await mutateRow<Row>(
        request,
        endpoint,
        { method: 'POST', signal: options?.signal },
        body,
      );
      if (row === null) {
        throw new Error('Supabase did not return the inserted row.');
      }
      return row;
    },
    async update(key, values, options) {
      const body = serializeValues(values, primaryKey);
      return mutateRow<Row>(
        request,
        keyUrl(key),
        { method: 'PATCH', signal: options?.signal },
        body,
      );
    },
    delete(key, options) {
      return mutateRow<Row>(request, keyUrl(key), {
        method: 'DELETE',
        signal: options?.signal,
      });
    },
  };
}

async function requestPage<Row>(
  request: ReturnType<typeof createRequest>,
  endpoint: URL,
  primaryKey: string,
  query: TableQuery<string>,
  signal?: AbortSignal,
) {
  const url = new URL(endpoint);
  const { offset, limit } = query;
  addPage(url, query, primaryKey);
  const headers = { Prefer: 'count=exact' };
  const response = await request(url, { headers, signal });
  const range = readPageRange(response);
  if (!response.ok) {
    const error = await responseError(response);
    // Only PostgREST's range error confirms an empty page. A gateway or
    // custom database error may otherwise share this status and header.
    if (
      response.status === 416 &&
      error.code === 'PGRST103' &&
      range &&
      range.start === undefined &&
      offset >= range.total
    ) {
      return { data: [], total: range.total };
    }
    throw error;
  }
  const data = await readRows<Row>(response);
  if (
    !range ||
    data.length !== Math.max(0, Math.min(limit, range.total - offset)) ||
    (data.length
      ? range.start !== offset || range.end !== offset + data.length - 1
      : range.start !== undefined)
  ) {
    throw new SupabaseConnectorError(
      'Supabase did not return a complete page with an exact total. Check the Data API row limit.',
      response.status,
    );
  }
  return { data, total: range.total };
}

async function mutateRow<Row>(
  request: ReturnType<typeof createRequest>,
  url: URL,
  {
    method,
    signal,
  }: { method: 'POST' | 'PATCH' | 'DELETE'; signal?: AbortSignal },
  body?: string,
) {
  const preference =
    method === 'POST'
      ? 'return=representation'
      : 'return=representation,handling=strict,max-affected=1';
  const headers = { Prefer: preference };
  const response = await request(url, { method, headers, body, signal });
  if (!response.ok) {
    throw await responseError(response);
  }
  return readOne(await readRows<Row>(response));
}

function createRequest(
  {
    apiKey,
    getAccessToken,
    fetch: fetchOverride,
  }: Omit<SupabaseConnectorOptions, 'url'>,
  schema: string,
) {
  return async (url: URL, init: RequestInit): Promise<Response> => {
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const token = await getAccessToken?.(signal);
    signal?.throwIfAborted();
    const headers = new Headers(init.headers);
    headers.set('apikey', apiKey);
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    headers.set(init.method ? 'Content-Profile' : 'Accept-Profile', schema);
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    // Never forward credentials through a gateway redirect.
    const request = { ...init, headers, redirect: 'error' } as const;
    return fetchOverride
      ? fetchOverride(url, request)
      : globalThis.fetch(url, request);
  };
}
