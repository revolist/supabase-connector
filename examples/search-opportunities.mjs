import { createSupabaseConnector } from '@revolist/supabase-connector';

const { SUPABASE_URL, SUPABASE_API_KEY, SUPABASE_ACCESS_TOKEN } = process.env;
const [organizationId, search, offset = '0', limit = '25'] =
  process.argv.slice(2);

if (
  !organizationId ||
  search === undefined ||
  !SUPABASE_URL ||
  !SUPABASE_API_KEY ||
  !SUPABASE_ACCESS_TOKEN
) {
  throw new Error(
    'Set the Supabase project URL, API key and user access token, then supply an organization ID and search text.',
  );
}

const opportunities = createSupabaseConnector({
  url: SUPABASE_URL,
  apiKey: SUPABASE_API_KEY,
  getAccessToken: () => SUPABASE_ACCESS_TOKEN,
}).table({
  schema: process.env.SUPABASE_SCHEMA ?? 'public',
  table: 'crm_opportunity_rows',
  primaryKey: 'id',
});

const page = await opportunities.list({
  offset: Number(offset),
  limit: Number(limit),
  sort: [{ column: 'rank', direction: 'asc' }],
  filters: [
    { column: 'organization_id', operator: 'eq', value: organizationId },
    { column: 'status', operator: 'eq', value: 'active' },
    {
      column: 'search_text',
      operator: 'contains',
      value: search,
      caseSensitive: false,
    },
  ],
});

console.log(JSON.stringify(page, null, 2));
