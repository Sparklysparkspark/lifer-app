# Download counter

`dl.liferwildlife.com/<tag>/<file>` counts a download and redirects to that file on the GitHub release.
The website's download buttons link here once `COUNTER_LIVE` is on in `docs/src/plugins/latestRelease.ts`.
What it keeps, and what it doesn't, is in `worker.js` and on the privacy page.

## Deploy (once)

From this folder, signed in with `npx wrangler login`:

1. `npx wrangler d1 create lifer-downloads`, then put the `database_id` it prints into `wrangler.toml`.
2. `npx wrangler d1 execute lifer-downloads --remote --file schema.sql`
3. `npx wrangler deploy`. This also adds `dl.liferwildlife.com` as the Worker's custom domain.
4. Check: `curl -sI https://dl.liferwildlife.com/v0.12.0/SHA256SUMS` answers 302 to GitHub.

Then turn on `COUNTER_LIVE` and the privacy page's Downloads line, and push.

Later changes: `npx wrangler deploy` again. Tests: `npm run test:scripts` from the repo root.

## Reading the numbers

In the Cloudflare dashboard, open Storage & Databases > D1 > `lifer-downloads` > Console, or run
`npx wrangler d1 execute lifer-downloads --remote --command "<query>"`.

Per file for a release:

```sql
SELECT file, sum(downloads) AS downloads, sum(uniques) AS people
FROM downloads WHERE tag = 'v0.12.0' GROUP BY file ORDER BY downloads DESC;
```

Per day:

```sql
SELECT day, sum(downloads) AS downloads, sum(uniques) AS people FROM downloads GROUP BY day ORDER BY day DESC;
```

By country:

```sql
SELECT country, sum(uniques) AS people FROM downloads GROUP BY country ORDER BY people DESC;
```

`people` counts someone once per file per day, so the same person downloading on two days counts twice.
