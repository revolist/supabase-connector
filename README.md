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
page ordering.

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

Run `pnpm install`, `pnpm test`, and `pnpm build` from the package directory.
