# Usage reports

On 2026-12-12 the collector went live at [analytics.hayzen.ca](https://analytics.hayzen.ca). The public page shows the previous UTC month's rounded university counts and links to the [policy](https://analytics.hayzen.ca/privacy).

## Read the private dashboard

Run this on the Docker host over SSH.

```sh
docker exec hayzen-insights node dashboard.mjs
```

Activity counts installations. The seven-day count stops at the start of the current UTC month when IDs change. Returning means active on at least two dates this month. A campus is counted once per installation per month after a successful real sync. Several installations can belong to one person.

For each provider, model and requested reasoning effort, the first turn in a desktop process counts a session. Each distinct thread seen in that session counts once. Session and conversation averages are approximate across the 30-day cutoff. Input and output averages per turn use only turns with the corresponding provider counts. A missing token measure is unknown. Providers vary in what they report. Startup measures process uptime when the local server creates the reporter. Errors include failed unary RPC calls, tool errors and failed model turns. Only structured HTTP 429 failures count toward the rate limit metric.

Batches stay in memory for a two-minute flush interval. Closing the app, network failures and DNS filtering can drop samples. Reporting is unauthenticated. Treat counts as estimates.

## Deploy

From the repository root, set HOST to the VPS SSH destination. The shared nginx-proxy and its ACME companion must already serve the webnet Docker network. The location configuration disables request logging on the HTTPS reporting route. The collector connects to PostgreSQL over a private socket. The database has no network interface exposed to other containers.

```sh
ssh "$HOST" 'mkdir -p /var/www/hayzen-insights'
ssh "$HOST" 'docker exec -i nginx-proxy sh -c "cat > /etc/nginx/vhost.d/analytics.hayzen.ca_location"' <<'EOF'
access_log off;
error_log /dev/null crit;
client_max_body_size 4k;
EOF
(cd ops/insights && tar -czf - Dockerfile compose.yml init.sql package*.json *.mjs *.html check.sh \
  -C ../../packages/contracts/src telemetry.ts) | ssh "$HOST" 'cd /var/www/hayzen-insights && tar xzf -'
ssh "$HOST" 'cd /var/www/hayzen-insights && docker compose build && sh check.sh && docker compose up -d --wait'
curl -fsS https://analytics.hayzen.ca/health
```

The check starts a disposable PostgreSQL container on a separate socket. It tests aggregation, retries, validation and university thresholds without adding artificial activity to the live dashboard. Keep the database volume across upgrades. Run `docker compose stop collector` in the deployment directory to pause ingestion.
