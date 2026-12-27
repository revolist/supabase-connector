export type TableColumn<Row> = Extract<keyof Row, string>;
export type TableKey = string | number;

type Comparison = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export type TableFilter<Column extends string> =
  | { column: Column; operator: Comparison; value: string | number | boolean }
  | { column: Column; operator: 'is'; value: null | boolean }
  /** PostgreSQL wildcard patterns. PostgREST also treats * as %. */
  | { column: Column; operator: 'like' | 'ilike'; value: string }
  | {
      column: Column;
      operator: 'contains' | 'startsWith' | 'endsWith';
      /** Literal text. Whitespace and wildcard characters are preserved. */
      value: string;
      /** Defaults to true. Case-insensitive matching uses the database collation. */
      caseSensitive?: boolean;
    };

export interface TableQuery<Column extends string> {
  offset: number;
  limit: number;
  /** Conditions are combined with AND. */
  filters?: readonly TableFilter<Column>[];
  /** Ordered by priority, with the primary key appended if needed. */
  sort?: readonly { column: Column; direction: 'asc' | 'desc' }[];
}

export interface TablePage<Row> {
  data: Row[];
  total: number;
}

export interface ConnectorRequestOptions {
  signal?: AbortSignal;
}

/** A flat, single-key table or view. Access depends on backend permissions. */
export interface TableConnector<
  Row extends object,
  Key extends TableKey = TableKey,
  Insert extends object = Partial<Row>,
  Update extends object = Partial<Row>,
> {
  list(
    query: TableQuery<TableColumn<Row>>,
    options?: ConnectorRequestOptions,
  ): Promise<TablePage<Row>>;
  get(key: Key, options?: ConnectorRequestOptions): Promise<Row | null>;
  insert(values: Insert, options?: ConnectorRequestOptions): Promise<Row>;
  update(
    key: Key,
    values: Update,
    options?: ConnectorRequestOptions,
  ): Promise<Row | null>;
  delete(key: Key, options?: ConnectorRequestOptions): Promise<Row | null>;
}
