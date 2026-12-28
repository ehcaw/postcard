# Cloudflare setup (ticket 2)

This runbook covers every checkbox of [ticket 2](../ISSUES.md#2-set-up-cloudflare), in order. Steps marked **script** can be done with [`scripts/cloudflare-setup.sh`](../scripts/cloudflare-setup.sh) instead of by hand. The checkboxes in ISSUES.md stay unticked until each step has really been done.

API details were checked against developers.cloudflare.com in December 2026.

Postcard used to be called Shard. The Worker, database, bucket, and Access names below are live and only seen by us, so they keep the old name.

| Thing | Name used here |
|---|---|
| Content zone | `pointer.ink` (or any other domain you choose; set `CONTENT_DOMAIN`) |
| App hostname | `usepostcard.app` (the apex of its own zone) |
| App Worker | `shard-app` (must match `name` in `apps/app`'s wrangler config) |
| Content Worker | `shard-content` (must match `name` in `apps/content`'s wrangler config) |
| D1 database | `shard` |
| R2 bucket | `shard-files` |
| Owner email | `<OWNER_EMAIL>` |

## Order at a glance

1. Add the content zone (by hand)
2. Create an API token (by hand)
3. D1 and R2 (**script**, or wrangler)
4. Wildcard DNS record (**script**, or dashboard)
5. Nothing. This was Cloudflare Access, which is [off since ticket 24](#5-cloudflare-access-off-since-ticket-24).
6. Fill in the wrangler configs from ticket 1
7. Deploy both Workers. This creates the route `*.pointer.ink/*` and the custom domain `usepostcard.app`.
8. Check workers.dev and preview URLs are off (**script** `workers` step, or dashboard)
9. [Verify](#verification)

## 1. Add the content zone

Checkbox: *Buy `pointer.ink` or choose another content domain, and add it as its own zone.*

1. Buy the domain (Cloudflare Registrar: **Domain Registration > Register Domains**, or another registrar). This costs money, so it is your call. Any domain works. It must not be a subdomain of `usepostcard.app`, because the content must be on a different site from the wrapper.
2. If it was bought elsewhere: **Add a domain**, enter `pointer.ink`, pick the **Free** plan, and change the registrar's nameservers to the two Cloudflare gives you. Wait until the zone shows **Active**. Registrar purchases are added as active zones automatically.
3. Copy the zone's **Zone ID** from the zone's Overview page (right-hand column). That is `CONTENT_ZONE_ID`. Copy `usepostcard.app`'s Zone ID too, as `APP_ZONE_ID`, and your **Account ID**, as `CLOUDFLARE_ACCOUNT_ID`.
4. Leave **SSL/TLS > Edge Certificates > Universal SSL** on (the default). Set **Always Use HTTPS** to on for the zone.

**Certificates.** Universal SSL covers the apex and *first-level* subdomains only: `pointer.ink` and `*.pointer.ink`. It does not cover deeper names such as `a.b.pointer.ink`, which would get no valid certificate. Artifact hostnames are always `<content_id>.pointer.ink`, one level, so the free certificate covers all of them. Never put a dot in a `content_id`. That is already guaranteed, because IDs are lowercase letters and numbers.

## 2. Create an API token

Only needed for the script. **My Profile > API Tokens > Create Token > Create Custom Token**:

| Scope | Permission | Access | Why |
|---|---|---|---|
| Account | D1 | Edit | create the database |
| Account | Workers R2 Storage | Edit | create the bucket |
| Account | Access: Apps and Policies | Edit | Access app and policy |
| Account | Workers Scripts | Edit | only for the `workers` step |
| Zone (`pointer.ink`) | DNS | Edit | wildcard record |
| Zone (`usepostcard.app`) | DNS | Read | optional check that the apex is free |

The dashboard calls the access level "Edit". The API reference calls the same permissions "Write". Restrict **Account Resources** to your account and **Zone Resources** to those two zones, and set a short TTL. Keep the token in your shell, never in a file in the repo:

```sh
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
export CLOUDFLARE_ACCOUNT_ID=<account id>
export CONTENT_ZONE_ID=<pointer.ink zone id>
export APP_ZONE_ID=<usepostcard.app zone id>
export OWNER_EMAIL=<OWNER_EMAIL>

scripts/cloudflare-setup.sh --dry-run   # reads only, prints what it would create
scripts/cloudflare-setup.sh             # runs d1, r2, dns, access
```

The script needs `curl` and `jq`. Every step checks for what it would create first, so running it again is safe. It never overwrites a DNS record it did not create. Run `scripts/cloudflare-setup.sh --help` for all variables.

The wrangler commands below use `wrangler login` (OAuth) or the same `CLOUDFLARE_API_TOKEN`.

## 3. D1 database and private R2 bucket

Checkbox: *Create the D1 database and a private R2 bucket.* Script steps `d1` and `r2`, or:

```sh
npx wrangler d1 create shard            # optional: --location wnam|enam|weur|eeur|apac|oc
npx wrangler r2 bucket create shard-files
npx wrangler r2 bucket lifecycle add shard-files "Delete uploads after a day" uploads/ --expire-days 1
```

`d1 create` prints the new database's UUID. That is the `database_id` for the config. Run `npx wrangler d1 list` to see it again.

R2 buckets are private by default: there is no `r2.dev` URL and no custom domain until you add one. Leave both off. The Workers reach the bucket only through their bindings. To check, run `npx wrangler r2 bucket dev-url get shard-files`. It should say the dev URL is disabled.

The lifecycle rule (ticket 27) deletes [uploaded files](../DESIGN.md#uploads) after a day. By then they have been copied into an artifact, or weren't needed. It must cover only `uploads/`, because published files are in the same bucket. To check, run `npx wrangler r2 bucket lifecycle list shard-files`.

## 4. Wildcard DNS record

Checkbox (first half): *Wildcard DNS record and Worker route for `*.pointer.ink`.* Script step `dns`, or in the `pointer.ink` zone go to **DNS > Records > Add record**:

| Type | Name | IPv6 address | Proxy status | TTL |
|---|---|---|---|---|
| AAAA | `*` | `100::` | Proxied (orange cloud) | Auto |

`100::` is a discard address. Nothing is ever sent to it, because the Worker route answers every request. The record must be **proxied**: a route only runs on proxied hostnames. Proxied wildcard records work on the Free plan.

**Why a route and not a custom domain here?** Custom domains don't support wildcards. Cloudflare's route docs suggest a custom domain instead of the `100::` pattern, but that only works for a single hostname. A wildcard route is the only way to serve `*.pointer.ink`.

The route itself (second half of the checkbox) goes in `apps/content`'s wrangler config, and `wrangler deploy` creates it. See [step 6](#6-fill-in-the-wrangler-configs). The pattern `*.pointer.ink/*` doesn't match the apex `pointer.ink`, so the apex has no record and doesn't resolve. That is fine.

## 5. Cloudflare Access (off since ticket 24)

Until milestone 3, Cloudflare Access stood in front of `usepostcard.app/a/*` and let only the owner in. Now the App Worker decides who can open what (see [DESIGN.md](../DESIGN.md#identity-and-access)).

**To put it back**, for example because of a hole in our own login, no code change or deploy is needed. It closes every artifact page to everyone but the owner, including public ones. The owner signs in twice: first to Access with an emailed code, then to Postcard.

- **Script:** set `OWNER_EMAIL`, `CLOUDFLARE_ACCOUNT_ID`, and a `CLOUDFLARE_API_TOKEN` with **Access: Apps and Policies > Edit**, then run `scripts/cloudflare-setup.sh access`.
- **Dashboard:** **Zero Trust > Access > Applications > Add an application > Self-hosted**:
  - Name: `Shard wrapper`
  - Session duration: `24h`
  - Public hostnames: two entries, because `/a/*` doesn't match `/a` itself: `usepostcard.app` with path `a`, and with path `a/*`
  - Policy: **Allow**, named `Shard owner only`, Include **Emails** `<OWNER_EMAIL>`. Nothing else in Include. Any other rule widens access.
  - Don't show it in the App Launcher.

**Don't** add `usepostcard.app` without a path, or `/*`. Either would put `/mcp` behind a login page that MCP clients can't pass. That also means Access doesn't protect `/mcp`. To close that too, remove the custom domain, which takes the whole app offline. Pages that are already open, and content links, keep working for up to an hour.

**To remove it again**, delete the application `Shard wrapper` under **Zero Trust > Access > Applications**, then the policy `Shard owner only` under **Policies**. Check it with step 3 of the [verification](#verification).

## 6. Fill in the wrangler configs

Ticket 1 owns these files, so this branch doesn't touch them. Once both exist, set these keys (shown as `wrangler.jsonc`; the TOML spelling is the same):

**`apps/app`** (App Worker):

```jsonc
{
  "name": "shard-app",
  "workers_dev": false,
  "preview_urls": false,
  "routes": [
    { "pattern": "usepostcard.app", "custom_domain": true }
  ],
  "d1_databases": [
    { "binding": "DB", "database_name": "shard", "database_id": "<uuid from step 3>" }
  ],
  "r2_buckets": [
    { "binding": "FILES", "bucket_name": "shard-files" }
  ]
}
```

**`apps/content`** (Content Worker). It has **no** D1 binding, per DESIGN.md:

```jsonc
{
  "name": "shard-content",
  "workers_dev": false,
  "preview_urls": false,
  "routes": [
    { "pattern": "*.pointer.ink/*", "zone_name": "pointer.ink" }
  ],
  "r2_buckets": [
    { "binding": "FILES", "bucket_name": "shard-files" }
  ]
}
```

Binding names (`DB`, `FILES`) are suggestions. Use whatever ticket 1 picked. Local dev (`wrangler dev`) uses local D1 and R2 and ignores `database_id`, so ticket 1 can start with a placeholder.

### Route `usepostcard.app` to the app Worker: custom domain, not a route

Checkbox: *Route `usepostcard.app` to the app Worker.* Use a **Custom Domain** (`"custom_domain": true` above), for these reasons:

- **It can only affect one hostname.** A custom domain is bound to exactly `usepostcard.app`. A route is a zone-wide pattern, and a loose one (`*usepostcard.app/*`) would capture every subdomain too.
- **Cloudflare manages the DNS record and certificate.** `wrangler deploy` creates both. With a route you would add a placeholder DNS record by hand and keep it in sync.
- **The Worker is the origin.** There is no "origin behind the route" to bypass or misconfigure.

Before the first deploy, check that `usepostcard.app` has no DNS record at its apex (script step `dns` checks this when `APP_ZONE_ID` is set). An existing CNAME blocks the custom domain. Custom domains get their own certificate, which appears in public Certificate Transparency logs. That is fine, because `usepostcard.app` is meant to be public.

## 7. Deploy both Workers

Once ticket 1's Workers exist (a placeholder `fetch` handler is enough for this ticket), run `wrangler deploy` in `apps/app` and in `apps/content`. Use whatever script ticket 1 adds. The deploy creates:

- the route `*.pointer.ink/*` → `shard-content` (zone `pointer.ink`)
- the custom domain `usepostcard.app` → `shard-app`, with its DNS record and certificate

Check them under **Workers & Pages > (worker) > Settings > Domains & Routes**.

## 8. Turn off workers.dev and preview URLs

Checkbox: *Turn off `workers.dev` and preview URLs for both Workers, so nothing bypasses Access.* Access is gone, but this stays: sign-in only works on `usepostcard.app`, and a second address would get around Access if it is ever put back.

`workers_dev: false` and `preview_urls: false` in both configs (step 6) do this on every deploy. Turning off workers.dev does **not** turn off preview URLs, so both keys are needed. Then confirm:

```sh
scripts/cloudflare-setup.sh workers   # checks both Workers, turns off whatever is still on
```

The dashboard equivalent: **Workers & Pages > (worker) > Settings > Domains & Routes**. `workers.dev` and **Preview URLs** should both show as disabled. The script uses `POST /accounts/{account_id}/workers/scripts/{name}/subdomain` with `{"enabled": false, "previews_enabled": false}`. Cloudflare marks that endpoint deprecated but it still works, and the wrangler keys are what keep it off.

## Verification

Both hostnames reach their Worker over HTTPS, and a signed-out visitor is asked to sign in.

```sh
# 1. App Worker over HTTPS (any status from the Worker is fine; a TLS or 52x error is not)
curl -sS -o /dev/null -w '%{http_code} %{ssl_verify_result}\n' https://usepostcard.app/

# 2. Content Worker over HTTPS, on any first-level name (wildcard record + route + Universal SSL)
curl -sS -o /dev/null -w '%{http_code} %{ssl_verify_result}\n' https://test123.pointer.ink/
curl -sSv https://anything-else.pointer.ink/ 2>&1 | grep -E 'subject:|issuer:|^< HTTP'

# 3. /a/test asks for a sign-in: expect 403 from the Worker, and no redirect
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://usepostcard.app/a/test
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://usepostcard.app/a

# 4. /mcp without a token: expect 401, and no redirect
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' -X POST https://usepostcard.app/mcp

# 5. No second address: workers.dev should not resolve to the Worker
#    (replace <subdomain> with the account's workers.dev subdomain)
curl -sS -o /dev/null -w '%{http_code}\n' https://shard-app.<subdomain>.workers.dev/a/test
```

Expected:

1. A status from the Worker (for example `200` or `404`) and `ssl_verify_result` `0`.
2. The same for any first-level name. The certificate subject or SAN covers `*.pointer.ink`.
3. `403` for both. In a browser, the page says "Sign-in needed". A `302` to `cloudflareaccess.com` means that Access is on.
4. `401`.
5. An error or a Cloudflare 404 page, not the Worker.

When each check passes, tick the matching checkbox in ISSUES.md.

## Token keys (ticket 5)

View tokens are signed with an Ed25519 key pair (see [`packages/shared/src/token.ts`](../packages/shared/src/token.ts)). The app Worker holds the private key. The content Worker holds only the public key, so it can check tokens but never issue them. Done on 2026-12-23. To set it up again:

1. Generate a pair: `node scripts/gen-token-keys.mjs`. It prints a `PRIVATE` and a `PUBLIC` JWK.
2. Store the private key as a secret on the **app Worker only**, pasting the `PRIVATE` line when asked:

   ```sh
   pnpm --filter @postcard/app exec wrangler secret put TOKEN_PRIVATE_KEY
   ```

   Never commit it, and never put it on the content Worker.
3. Put the `PUBLIC` line in `apps/content/wrangler.jsonc` as `vars.TOKEN_PUBLIC_KEY` (it is public, so it is committed). It goes inside a JSON string, so put a backslash before each inner quote: `"{\"kty\":\"OKP\",...}"`. Then run `pnpm types` and deploy the content Worker.

Until step 3 is done, every token fails to verify. Tests don't need either step: each run makes its own throwaway key pair in `vitest.config.ts`. To rotate, repeat all three steps and deploy both Workers. Tokens signed with the old key stop working, and they last an hour at most anyway.

## MCP secret (removed in ticket 24)

Before there was sign-in, `/mcp` took one shared secret. The code no longer reads it. If the App Worker still has it, delete it, and remove any client that uses it:

```sh
pnpm --filter @postcard/app exec wrangler secret delete MCP_SECRET
claude mcp remove postcard   # then connect again, as in docs/workos-setup.md
```

## Current setup

Done on 2026-12-21. Everything below passed the [verification](#verification) checks.

| Thing | Value |
|---|---|
| Content domain | `pointer.ink` (registered at Namecheap, DNS on Cloudflare) |
| App domain | `usepostcard.app` (DNS on Cloudflare). Until 2026-12-25 the app was at `shard.wache.dev`. |
| D1 `database_id` | `3c21af1b-b8eb-48c2-822d-72875119330a` |
| Access team domain | `wispy-fire-c761.cloudflareaccess.com` (no application since ticket 24) |

The Worker routes come from the wrangler configs. Merges to `main` deploy them (next section). To deploy by hand, use `pnpm deploy:app` and `pnpm deploy:content`.

## Deploys from GitHub Actions

`.github/workflows/deploy-app.yml` and `deploy-content.yml` run when a merge to `main` changes files their Worker is built from. Either can also be started by hand from the **Actions** tab. They need two repository secrets:

1. Create a new API token, separate from the one in step 2. Start from the **Edit Cloudflare Workers** template and add **Account > D1 > Edit**, which the migration check uses. Limit it to this account and the zones `pointer.ink` and `usepostcard.app`.
2. Store the token and the account ID. Each command asks for the value:

```sh
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
```

The app deploy never applies D1 migrations. If one is pending it stops before deploying: apply it as in the [README](../README.md), then re-run the workflow.

## Email for reports

The App Worker emails the admin when someone reports an artifact. Cloudflare sends to verified addresses for free. Until this is set up, reports are stored but no email goes out.

1. In the dashboard, open `usepostcard.app`, then **Email > Email Routing**, and turn it on. It adds MX and TXT records. If the domain already receives email somewhere else, stop here, because they would replace that.
2. Under **Destination addresses**, add the admin's address, and open the link that Cloudflare sends to it.
3. Check that it is the address of the admin's Postcard account, which `whoami` shows.

To test it, open a public or unlisted artifact while signed out, choose **Report**, and send one. The sender is `reports@usepostcard.app`, so look in spam too.

The rate limits and the daily cleanup need no setup. They come from `apps/app/wrangler.jsonc`. Runs of the cleanup are under the Worker's **Settings > Trigger events**.

## Rollback

Everything here can be undone in the dashboard: delete the DNS record, the R2 bucket (it must be empty), and the D1 database (`npx wrangler d1 delete shard`). Remove a route or custom domain by deleting it from the config and redeploying, or under **Domains & Routes**.
