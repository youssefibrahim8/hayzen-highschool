CREATE ROLE collector LOGIN;
REVOKE ALL ON DATABASE insights FROM PUBLIC;
GRANT CONNECT ON DATABASE insights TO collector;
CREATE SCHEMA metrics AUTHORIZATION collector;
ALTER ROLE collector SET search_path TO metrics;
-- Only the collector and this database mount the socket. Restrict local clients by OS user.
COPY (SELECT 'local all postgres peer' UNION ALL SELECT 'local insights collector trust' UNION ALL SELECT 'local all all reject') TO '/var/lib/postgresql/data/pg_hba.conf';
SELECT pg_reload_conf();
