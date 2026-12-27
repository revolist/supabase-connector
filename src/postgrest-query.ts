import type { TableFilter, TableQuery } from './table.js';

export function checkIdentifier(value: string): void {
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new TypeError('Expected a simple database identifier.');
  }
}

function quoteFilterValue(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

type LiteralFilter = Extract<
  TableFilter<string>,
  { operator: 'contains' | 'startsWith' | 'endsWith' }
>;

export function isLiteralFilter(
  filter: TableFilter<string>,
): filter is LiteralFilter {
  const { operator } = filter;
  return (
    operator === 'contains' ||
    operator === 'startsWith' ||
    operator === 'endsWith'
  );
}

function encodeLiteral(filter: LiteralFilter): string {
  const { column, operator, value, caseSensitive = true } = filter;
  const text = checkPattern(value);
  if (typeof caseSensitive !== 'boolean') {
    throw new TypeError('Expected a boolean caseSensitive option.');
  }

  // Escape PostgreSQL regex syntax first, then the PostgREST AND expression.
  // LIKE cannot represent a literal *, since PostgREST translates it to %.
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = operator === 'startsWith' ? '^' : '';
  const end = operator === 'endsWith' ? '$' : '';
  const pattern = text === '' ? '^' : start + literal + end;
  const match = caseSensitive ? 'match' : 'imatch';
  return `${column}.${match}.${quoteFilterValue(pattern)}`;
}

function checkPattern(value: string): string {
  // URLSearchParams replaces unpaired surrogates, and PostgreSQL rejects NUL.
  if (typeof value !== 'string' || /[\u0000\uD800-\uDFFF]/u.test(value)) {
    throw new TypeError('Expected a valid Unicode text pattern without NUL.');
  }
  return value;
}

function encodeFilter(filter: TableFilter<string>): string {
  const { column, operator, value } = filter;
  checkIdentifier(column);
  if (isLiteralFilter(filter)) {
    return encodeLiteral(filter);
  }
  if (operator === 'like' || operator === 'ilike') {
    return `${column}.${operator}.${quoteFilterValue(checkPattern(value))}`;
  }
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
    return `${column}.${operator}.${quoteFilterValue(value)}`;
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

export function readTotal(response: Response): number | undefined {
  const match = /^(?:\*|\d+-\d+)\/(\d+)$/.exec(
    response.headers.get('content-range') ?? '',
  );
  const total = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(total) ? total : undefined;
}
