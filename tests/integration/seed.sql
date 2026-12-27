CREATE ROLE connector_guest NOLOGIN;
CREATE ROLE connector_user NOLOGIN;
CREATE ROLE connector_authenticator LOGIN NOINHERIT;
GRANT connector_guest, connector_user TO connector_authenticator;

CREATE SCHEMA connector_test;
CREATE TABLE connector_test.crm_opportunity_rows (
  id integer PRIMARY KEY,
  organization_id text NOT NULL,
  status text NOT NULL,
  search_text text,
  rank integer NOT NULL,
  done boolean,
  "order" text NOT NULL DEFAULT 'sort',
  "offset" text NOT NULL DEFAULT 'skip',
  "limit" text NOT NULL DEFAULT 'take'
);

INSERT INTO connector_test.crm_opportunity_rows
  (id, organization_id, status, search_text, rank, done)
VALUES
  (1, 'tenant-a', 'active', 'Alpha Pro', 10, true),
  (2, 'tenant-a', 'active', 'alpha Pro', 10, false),
  (3, 'tenant-a', 'active', 'Alpha Progress', 10, NULL),
  (4, 'tenant-a', 'active', 'xAlpha Pro', 20, false),
  (5, 'tenant-a', 'closed', 'Alpha Pro', 20, false),
  (6, 'tenant-a', 'active', $text$  50%_*\,("東京")&+ [x].?^$|{} 😀  $text$, 30, false),
  (7, 'tenant-a', 'active', '50abc plain 東京', 30, false),
  (8, 'tenant-a', 'active', '', 30, false),
  (9, 'tenant-a', 'active', NULL, 30, NULL),
  (10, 'tenant-a', 'active', E'line\nnext', 30, false),
  (11, 'tenant-b', 'active', 'Alpha Pro', 10, true);

ALTER TABLE connector_test.crm_opportunity_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON connector_test.crm_opportunity_rows TO connector_user
USING (organization_id = current_setting('request.jwt.claims', true)::jsonb->>'sub');

GRANT USAGE ON SCHEMA connector_test TO connector_guest, connector_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON connector_test.crm_opportunity_rows TO connector_user;
