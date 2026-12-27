# Search opportunities

The example searches the `crm_opportunity_rows` relation for active
opportunities in one organization. The schema requires `id`,
`organization_id`, `status`, `search_text`, and `rank`.
Use a publishable or anon API key, an ordinary signed-in user's access token,
and a relation with appropriate grants and row-level security.

From the connector checkout, run `pnpm build`, set `SUPABASE_URL`,
`SUPABASE_API_KEY`, and `SUPABASE_ACCESS_TOKEN` in your environment, then run

```sh
node examples/search-opportunities.mjs tenant-a 'alpha pro' 0 2
node examples/search-opportunities.mjs tenant-a 'alpha pro' 2 2
```

The last two arguments are offset and limit. Set `SUPABASE_SCHEMA` for a
non-public schema. The command prints the requested page with the exact total.
The [integration fixture](../tests/integration/seed.sql) defines a synthetic
version of the relation.
