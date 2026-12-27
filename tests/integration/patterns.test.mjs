import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createSupabaseConnector } from '../../dist/index.js';
import { startGateway, userToken } from './gateway.mjs';

let server;
let tenant;
let table;

before(async () => {
  const gateway = await startGateway();
  server = gateway.server;
  tenant = 'tenant-a';
  table = createSupabaseConnector({
    url: gateway.url,
    apiKey: 'fixture-only',
    getAccessToken: () => userToken(tenant),
  }).table({
    schema: 'connector_test',
    table: 'crm_opportunity_rows',
    primaryKey: 'id',
  });
  // Wait for the real PostgREST schema cache after starting the containers.
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(`${gateway.url}/rest/v1/`);
    await response.body?.cancel();
    if (response.ok) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('The local PostgREST server did not become ready.');
});

after(() => server?.close());

const filter = (column, operator, value) => ({ column, operator, value });
const text = (operator, value, caseSensitive) => ({
  ...filter('search_text', operator, value),
  caseSensitive,
});

async function expectRows(filters, ids) {
  const { data, total } = await table.list({ offset: 0, limit: 50, filters });
  assert.deepEqual(
    data.map(({ id }) => id),
    ids,
  );
  assert.equal(total, ids.length);
}

test('runs native LIKE and ILIKE wildcard matching, including * as an alias', async () => {
  await expectRows([text('like', 'Alpha Pro*')], [1, 3, 5]);
  await expectRows([text('ilike', 'ALPHA PRO%')], [1, 2, 3, 5]);
  await expectRows([text('like', 'Alph_ Pro')], [1, 5]);
  await expectRows([text('like', '')], [8]);
  await expectRows([text('like', '%,("東京")&+%')], [6]);
});

test('matches literal substring, prefix and suffix with case options', async () => {
  await expectRows([text('contains', 'Alpha Pro')], [1, 3, 4, 5]);
  await expectRows([text('startsWith', 'ALPHA Pro', false)], [1, 2, 3, 5]);
  await expectRows([text('endsWith', 'a Pro')], [1, 2, 4, 5]);
  await expectRows([text('endsWith', 'A PRO', false)], [1, 2, 4, 5]);
  await expectRows([text('contains', 'ALPHA', false)], [1, 2, 3, 4, 5]);
});

test('preserves literal metacharacters, Unicode, whitespace and empty strings', async () => {
  for (const value of [
    '%',
    '_',
    '*',
    '\\',
    ',("東京")&+',
    '[x].?^$|{} 😀',
    '  50',
  ]) {
    await expectRows([text('contains', value)], [6]);
  }
  await expectRows([text('startsWith', '  50%_*\\')], [6]);
  await expectRows([text('endsWith', '^$|{} 😀  ')], [6]);
  await expectRows([text('contains', '50%_*\\,("東京")&+ [x].?^$|{} 😀')], [6]);
  await expectRows([text('contains', 'line\nnext')], [10]);
  for (const operator of ['contains', 'startsWith', 'endsWith']) {
    await expectRows([text(operator, '')], [1, 2, 3, 4, 5, 6, 7, 8, 10]);
  }
  await expectRows([text('startsWith', '  x')], []);
});

test('preserves comparison and IS predicates alongside text predicates', async () => {
  const cases = [
    ['eq', 10, [1, 2, 3]],
    ['neq', 10, [4, 5]],
    ['gt', 10, [4, 5]],
    ['gte', 10, [1, 2, 3, 4, 5]],
    ['lt', 20, [1, 2, 3]],
    ['lte', 20, [1, 2, 3, 4, 5]],
  ];
  for (const [operator, value, ids] of cases) {
    await expectRows(
      [filter('rank', operator, value), text('contains', 'Pro')],
      ids,
    );
  }
  for (const [value, ids] of [
    [true, [1]],
    [false, [2, 4, 5]],
    [null, [3]],
  ]) {
    await expectRows(
      [filter('done', 'is', value), text('contains', 'Pro')],
      ids,
    );
  }
});

test('ANDs repeated and reserved-column predicates before stable paging and exact counting', async () => {
  const query = {
    limit: 2,
    sort: [{ column: 'rank', direction: 'asc' }],
    filters: [
      filter('organization_id', 'eq', 'tenant-a'),
      filter('status', 'eq', 'active'),
      text('contains', 'alpha', false),
      text('contains', 'Pro'),
      filter('order', 'startsWith', 'so'),
      filter('offset', 'endsWith', 'ip'),
      filter('limit', 'like', 'ta%'),
    ],
  };
  for (const [offset, ids] of [
    [0, [1, 2]],
    [2, [3, 4]],
    [4, []],
    [20, []],
  ]) {
    const { data, total } = await table.list({ ...query, offset });
    assert.deepEqual(
      data.map(({ id }) => id),
      ids,
    );
    assert.equal(total, 4);
  }
});

test('applies RLS to results and exact counts using each ordinary user JWT', async () => {
  await expectRows([text('contains', 'Alpha Pro')], [1, 3, 4, 5]);
  tenant = 'tenant-b';
  try {
    await expectRows([text('contains', 'Alpha Pro')], [11]);
    await expectRows(
      [
        filter('organization_id', 'eq', 'tenant-a'),
        text('contains', 'Alpha Pro'),
      ],
      [],
    );
    assert.equal(await table.get(1), null);
  } finally {
    tenant = 'tenant-a';
  }
});

test('preserves connector CRUD over the same authenticated session', async () => {
  const row = {
    id: 100,
    organization_id: 'tenant-a',
    status: 'active',
    rank: 0,
    search_text: 'Test*',
  };
  const inserted = await table.insert(row);
  try {
    assert.equal(inserted.id, row.id);
    assert.deepEqual(await table.get(row.id), inserted);
    await expectRows([text('endsWith', 'Test*')], [100]);
    assert.equal(
      (await table.update(row.id, { search_text: 'Changed' })).search_text,
      'Changed',
    );
    await expectRows([text('endsWith', 'Test*')], []);
  } finally {
    assert.equal((await table.delete(row.id)).id, row.id);
  }
  assert.equal(await table.get(row.id), null);
});
