# Shard

Publish artifacts over MCP and share them by link. See [ROADMAP.md](ROADMAP.md), [DESIGN.md](DESIGN.md), and [ISSUES.md](ISSUES.md).

## Layout

| Path | What |
|---|---|
| `apps/app` | App Worker (`shard.wache.dev`). Trusted. Binds D1 (`DB`) and R2 (`FILES`). |
| `apps/content` | Content Worker (`*.pointer.ink`). Serves untrusted files. Binds R2 (`FILES`) only, never D1. |
| `packages/shared` | Code used by both Workers. |

## Development

Needs Node 26 and pnpm 12.

```sh
pnpm install
pnpm check          # type check every package, then run every test
```

Run the Workers locally. Wrangler keeps local D1 and R2 data in each app's `.wrangler/` folder; nothing touches Cloudflare.

```sh
pnpm dev:app        # http://localhost:8787/health
pnpm dev:content    # http://localhost:8788/health
```

Tests run inside the Workers runtime with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), with isolated local D1 and R2 storage.

After changing a `wrangler.jsonc`, regenerate the binding types with `pnpm types` and commit the updated `worker-configuration.d.ts`.

The D1 `database_id` and R2 bucket name in the Wrangler configs are placeholders until the Cloudflare resources exist (ticket 2). Both configs set `workers_dev` and `preview_urls` to `false`, so nothing can bypass Cloudflare Access.
