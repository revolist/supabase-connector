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
}).table<Task, string, Pick<Task, 'title'>, Partial<Pick<Task, 'title' | 'status'>>>({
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
page ordering and checks the exact `Content-Range` against the requested
offset and result length. An out-of-range HTTP 416 is treated as an empty
page only when it carries PostgREST's `PGRST103` range error and a matching
exact total. Other HTTP errors are surfaced to the application. Keep the
requested page size within the project's Data API row limit. Exact counts and offset pagination can be expensive on
large tables; they are not a snapshot of a changing dataset.

### Authorization and writes

A publishable key alone accesses the anonymous role, not the current
authenticated user. For protected tables, use your existing Supabase Auth
client and resolve the current session on every request:

```ts
getAccessToken: async () => {
  const { data, error } = await supabaseAuthClient.auth.getSession();
  if (error) throw error;
  return data.session?.access_token ?? null;
},
```

Here `supabaseAuthClient` is the application's own client, not a dependency
of the connector. Gate signed-in screens in the host app and clear or
recreate cached rows when the session or authorization scope changes.
Configure and test grants and RLS for both `anon` and `authenticated`
roles. For multi-user data, check row ownership in `SELECT`, `INSERT`,
`UPDATE` (both `USING` and `WITH CHECK`) and `DELETE` policies.
See [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
and [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security).
Keep keys with elevated permissions out of browser bundles.

Each mutation sends a single JSON row or patch. A patch must contain at
least one serialized field and may not change the primary key. Writes request
the server row representation, so the role also needs permission to read the
affected row. Updates and deletes use PostgREST's
[`handling=strict,max-affected=1`](https://docs.postgrest.org/en/stable/references/api/preferences.html#max-affected)
guard; use a compatible gateway that accepts this preference. The connector
does not retry or apply an optimistic change to your UI.

Replace an optimistic row with the returned row on success (the server may
normalize values or fill fields). Treat `null` on update/delete as not
confirmed, and reconcile with a fresh read by the stable key. HTTP errors
expose `SupabaseConnectorError.status` and `.code`. A timeout, network
error or aborted request does not prove a mutation was rolled back; re-read
before retrying a write. In particular, do not automatically retry an insert
that might already have committed.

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

Run `corepack pnpm install --frozen-lockfile`, `corepack pnpm test` and
`corepack pnpm build` from the package directory. The pinned package
manager is recorded in `package.json`.

Tests include a loopback HTTP fixture with synthetic rows and tokens,
including owner-scoped reads, denied mutations and application reconciliation.
It is an HTTP contract test, not a live Supabase service or proof of a
project's actual RLS configuration.
