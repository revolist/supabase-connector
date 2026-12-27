# Changelog

## 0.2.0

- Added `like` and `ilike` wildcard filters and literal `contains`,
  `startsWith`, and `endsWith` filters. Literal filters support
  `caseSensitive: false` on PostgREST 10 and later.
- Text filters compose with existing AND filters, primary-key ordering, offset
  pagination, and exact counts.
- Added a runnable CRM-style search example and a PostgreSQL/PostgREST
  integration suite with two synthetic tenants and row-level security.
- `TableFilter` now includes text operators. Consumers that exhaustively
  handle the full union need to cover the new operators when upgrading.
