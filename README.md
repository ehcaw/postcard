# Postcard

Publish artifacts over MCP and share them by link. See [ROADMAP.md](ROADMAP.md), [DESIGN.md](DESIGN.md), and [ISSUES.md](ISSUES.md).

## Connect Claude Code

```sh
claude mcp add --scope user --transport http postcard https://usepostcard.app/mcp
claude mcp login postcard
```

The second command opens the browser to sign in. Only accounts that the owner has allowed can create artifacts. To try this against a local server, see [docs/workos-setup.md](docs/workos-setup.md#7-connect-claude-code).

## Command line

The CLI does the same things as MCP, without an agent. It needs Node 26 and a clone of this repo:

```sh
pnpm install
pnpm add --global ./packages/cli
postcard login
```

```sh
postcard list
postcard create "My page" ./site                       # a folder with an index.html
postcard edit <id> <base-version> css/site.css=new.css  # a new version, at the same link
postcard read <id> --path index.html > index.html
postcard --help
```

Its commands are the tools that the server lists, with the server's descriptions and rules, so a change in `apps/app/src/mcp.ts` shows up in the CLI by itself. Answers are JSON. For a local server, set `POSTCARD_URL=http://localhost:8790`.

## Layout

| Path | What |
|---|---|
| `apps/app` | App Worker (`usepostcard.app`). Trusted. Binds D1 (`DB`) and R2 (`FILES`). |
| `apps/content` | Content Worker (`*.pointer.ink`). Serves untrusted files. Binds R2 (`FILES`) only, never D1. |
| `packages/cli` | The `postcard` command, an MCP client for the App Worker. |
| `packages/shared` | Code used by both Workers. |

## Development

Needs Node 26 and pnpm 12.

```sh
pnpm install
pnpm check          # type check every package, then run every test
```

Run the Workers locally. Wrangler keeps local D1 and R2 data in each app's `.wrangler/` folder; nothing touches Cloudflare.

```sh
pnpm dev:app        # http://localhost:8790/health
pnpm dev:content    # http://localhost:8788/health
```

Tests run inside the Workers runtime with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), with isolated local D1 and R2 storage.

After changing a `wrangler.jsonc`, regenerate the binding types with `pnpm types` and commit the updated `worker-configuration.d.ts`.

The Wrangler configs point at the real D1 database, R2 bucket, and routes, set up as in [docs/cloudflare-setup.md](docs/cloudflare-setup.md). `wrangler dev` still uses local storage only. If `apps/app/migrations` has new files, apply them to the real database before deploying: `pnpm --filter @postcard/app exec wrangler d1 migrations apply shard --remote`. Merging to `main` deploys each Worker whose files changed ([.github/workflows](.github/workflows)). The app deploy stops if a migration is pending. To deploy by hand, use `pnpm deploy:app` and `pnpm deploy:content`. Both configs set `workers_dev` and `preview_urls` to `false`, so each Worker has only its own address.
