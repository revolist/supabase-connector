# Supabase Table Connector

A TypeScript adapter for the Supabase Data API. It supports paginated reads,
sorting, filters, and CRUD on tables and views with a single primary key. Use
it with plain TypeScript, RevoGrid Core, or the RevoGrid Pro remote-data plugins.

## Install

```sh
pnpm add @revolist/supabase-connector
```

The package has no runtime dependencies. Use it in browsers or compatible
Node.js runtimes with Fetch support.

## Read tasks from Supabase

Use the project's publishable key in browser code. When the application
requires sign-in, supply the current user's access token through
`getAccessToken`. PostgreSQL grants and row-level security control read and
write access. Keep service-role keys and database credentials on the server.

```ts
import { createSupabaseConnector } from '@revolist/supabase-connector';

type Task = {
  id: string;
  title: string;
  status: 'todo' | 'done';
};

const tasks = createSupabaseConnector({
  url: import.meta.env.VITE_SUPABASE_URL,
  apiKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
}).table<
  Task,
  string,
  Pick<Task, 'title'>,
  Partial<Pick<Task, 'title' | 'status'>>
>({
  table: 'tasks',
  primaryKey: 'id',
});

const { data, total } = await tasks.list({
  offset: 0,
  limit: 25,
  filters: [{ column: 'status', operator: 'neq', value: 'done' }],
  sort: [{ column: 'title', direction: 'asc' }],
});
```

With a read-only database role, use `list` and `get`. If the signed-in user
has permission to write, use `insert`, `update`, and `delete`.
An update or delete returns `null` when no row matches under the current
permissions. The connector appends the primary key to the sort for stable
page ordering.

## Search text columns

Add a text predicate to the same `filters` array as your existing comparison
and `is` predicates. The server combines them with AND, including repeated
predicates on the same column.

```ts
const { data, total } = await tasks.list({
  offset: 0,
  limit: 25,
  filters: [
    { column: 'status', operator: 'eq', value: 'todo' },
    {
      column: 'title',
      operator: 'contains',
      value: '50%_*',
      caseSensitive: false,
    },
  ],
  sort: [{ column: 'title', direction: 'asc' }],
});
```

| Operator                             | Value and behavior                                                                                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `like`, `ilike`                      | Raw PostgreSQL LIKE patterns. `%` matches zero or more characters, `_` matches one, and PostgREST treats `*` as an alias for `%`. Use `like` for case-sensitive patterns and `ilike` for case-insensitive patterns. |
| `contains`, `startsWith`, `endsWith` | Literal text anywhere, at the beginning, or at the end of the column. Matching is case-sensitive by default. Set `caseSensitive: false` for case-insensitive matching.                                              |

Literal filters preserve whitespace, Unicode, and punctuation, including
`%`, `_`, `*`, and backslashes. PostgreSQL determines case equivalence from
the column collation. The connector does not normalize Unicode. All text
predicates exclude SQL NULL. Use `is` with `null` to select NULL values. An
empty literal matches every non-NULL text value. An empty raw pattern matches
only empty text.

Literal filters require [PostgREST 10 or later](https://docs.postgrest.org/en/v11/releases/v10.0.0.html)
and a PostgreSQL collation that supports regular-expression matching. The
connector generates escaped `match`/`imatch` predicates internally. If the
server rejects the operator or collation, the request fails with
`SupabaseConnectorError` and retains the server status and code. Pass strings
without NUL or unpaired UTF-16 surrogates.

PostgREST filters under the current user's permissions before applying
offset and limit. `total` is the exact number of visible matching rows
before pagination. A page beyond the end has empty `data` and retains the
matching total. For large tables, evaluate text indexes with your patterns
and collation. PostgreSQL's `pg_trgm` indexes can support some substring
queries. Check the execution plan and the cost of exact counts on your data.

### Migrate from a fetch URL adapter

Add a `contains` filter on your search column and set
`caseSensitive: false` to replace an adapter that injects an `ilike`
substring pattern. Remove the URL rewrite and wildcard escaping. Keep
debouncing, empty-input behavior, and any business-specific normalization in
your application. Keep resolving the signed-in user's token for each request.

The [runnable opportunities example](examples/README.md) combines literal
search, tenant and status predicates, stable ordering, and pagination.
Existing comparison, IS, and CRUD call sites keep their signatures. Code
that exhaustively handles `TableFilter` needs cases for the new operators.

## Connect to a RevoGrid table

In RevoGrid Core, assign the returned rows to the grid's `source`.
For remote pagination in Pro, pass the same table to `createTableLoader`.

```ts
import { createTableLoader, PaginationPlugin } from '@revolist/revogrid-pro';

grid.plugins = [PaginationPlugin];
grid.pagination = {
  itemsPerPage: 25,
  initialPage: 0,
  total: 0,
  loadData: createTableLoader(tasks),
};
```

This adapter handles table requests. The application owns the Supabase Auth
session and write behavior. RevoGrid Pro owns its pagination, caching, and
infinite-scroll integrations.

## Migrate from RevoGrid Pro

Change the source of `createSupabaseConnector` and its Supabase-specific types
from `@revolist/revogrid-pro` to `@revolist/supabase-connector`. Keep using the Pro
package for the generic table loader and pagination plugin if your app uses them.

## Development

Run `pnpm install --frozen-lockfile`, `pnpm test`, `pnpm typecheck`, and
`pnpm build` from the package directory.

Run the authenticated integration suite against disposable PostgreSQL and
PostgREST containers. It uses synthetic data and two signed fixture-user JWTs.

```sh
docker compose -f tests/integration/compose.yml up -d
pnpm test:integration
docker compose -f tests/integration/compose.yml down -v
```

The suite defaults to the local PostgREST port in Compose. Set
`POSTGREST_URL` to use another loopback port with the same fixture schema and
PostgREST configuration. Local results do not cover managed Supabase Auth or
the managed Data API gateway.
