import type { TableFilter, TableQuery } from './table.js';

export function checkIdentifier(value: string): void {
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new TypeError('Expected a simple database identifier.');
  }
}

function encodeFilter({
  column,
  operator,
  value,
}: TableFilter<string>): string {
  checkIdentifier(column);
  if (operator === 'is') {
    if (value !== null && typeof value !== 'boolean') {
      throw new TypeError('Expected a null or boolean IS filter.');
    }
    return `${column}.is.${value}`;
  }
  if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(operator)) {
    throw new TypeError('Unsupported table filter operator.');
  }
  if (typeof value === 'string') {
    const quoted = value.replace(/[\\"]/g, '\\$&');
    return `${column}.${operator}."${quoted}"`;
  }
  if (typeof value === 'boolean' || Number.isFinite(value)) {
    return `${column}.${operator}.${value}`;
  }
  throw new TypeError(
    'Expected a text, boolean or finite numeric filter value.',
  );
}

export function addFilters(
  url: URL,
  filters?: readonly TableFilter<string>[],
): void {
  if (filters?.length) {
    // The logic parameter also supports columns named order, limit or offset.
    url.searchParams.set('and', `(${filters.map(encodeFilter).join(',')})`);
  }
}

export function addPage(
  url: URL,
  query: TableQuery<string>,
  primaryKey: string,
): void {
  const { offset, limit, filters, sort = [] } = query;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  ) {
    throw new RangeError(
      'Expected a non-negative offset and a positive limit.',
    );
  }
  const order = sort.map(({ column, direction }) => {
    checkIdentifier(column);
    if (direction !== 'asc' && direction !== 'desc') {
      throw new TypeError(
        'Expected an ascending or descending sort direction.',
      );
    }
    return `${column}.${direction}`;
  });
  if (!sort.some(({ column }) => column === primaryKey)) {
    order.push(`${primaryKey}.asc`);
  }
  url.searchParams.set('offset', String(offset));
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('order', order.join(','));
  addFilters(url, filters);
}

/** PostgREST reports an inclusive range, or '*' for an empty result. */
export function readPageRange(
  response: Response,
):
  | { total: number; start: number; end: number }
  | { total: number; start?: undefined; end?: undefined }
  | undefined {
  const match = /^(?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(
    response.headers.get('content-range') ?? '',
  );
  if (!match) {
    return undefined;
  }
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total)) {
    return undefined;
  }
  if (match[1] === undefined) {
    return { total };
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start > end ||
    end >= total
  ) {
    return undefined;
  }
  return { total, start, end };
}
