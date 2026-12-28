# WorkOS setup (ticket 17)

This runbook covers [ticket 17](../ISSUES.md#17-set-up-workos). Everything is done by hand in the [WorkOS dashboard](https://dashboard.workos.com). Menu names were checked against workos.com/docs in December 2026, except where a step says otherwise.

WorkOS gives you two separate environments, and nothing carries over between them. Do steps 2 to 6 in staging first, which is free. Do step 1 and repeat the rest in production before going live.

| | Staging | Production |
|---|---|---|
| Used for | `pnpm dev:app` on your own machine | `usepostcard.app` |
| Redirect URI | `http://localhost:8790/auth/callback` | `https://usepostcard.app/auth/callback` |
| Sign-out URI | `http://localhost:8790/auth/signed-out` | `https://usepostcard.app/auth/signed-out` |
| Resource indicator | `http://localhost:8790/mcp` | `https://usepostcard.app/mcp` |

## 1. Unlock production (not needed for staging)

Add a payment method on the **Billing** page. Production stays locked without one, but sign-in is free up to 1 million users a month.

**Don't buy the custom domain** ($99 a month). Without it, the login page is on a generated domain such as `youthful-ginger-43.authkit.app`. Production works without it.

## 2. Sign-in settings

1. Find the AuthKit domain on the **Domains** page, and note it.
2. Under the authentication settings, turn on the ways to sign in that you want. An emailed code (Magic Auth) is enough, and needs no password.
3. Leave sign-up open, so that people without an account can view what was sent to them. The docs don't name this setting's place in the menu.

Email verification is always on, so there is nothing to set.

## 3. Redirects

**Applications** > the application > **Redirects**: add the redirect URI and the sign-out URI from the table, and make each the default. The match is exact. Without a sign-out URI, people see an error when they sign out.

Note the application's **client ID**, which starts with `client_`.

## 4. MCP

1. Add the resource indicator from the table. It must match exactly, because it becomes the token's audience. If there is none, tokens carry the client ID as their audience, and we refuse them.
2. **Connect** > **Configuration**: turn on **Client ID Metadata Document**. It is off by default.
3. Leave **Dynamic Client Registration** off. Claude Code reaches the login page without it.

## 5. API key

The key can do anything in its environment. Never commit it or paste it into a chat.

**Staging:** copy `apps/app/.dev.vars.example` to `apps/app/.dev.vars`, which git ignores, and fill in the staging key, client ID and AuthKit domain. Then create the local database tables:

```sh
pnpm --filter @postcard/app exec wrangler d1 migrations apply shard --local
```

**Production:** the key is shown only once, so save it in your password manager. Store it on the app Worker only, pasting it when asked:

```sh
pnpm --filter @postcard/app exec wrangler secret put WORKOS_API_KEY
```

The production client ID and AuthKit domain aren't secret. They become plain vars in `apps/app/wrangler.jsonc`. Web login stays off in production until `WORKOS_CLIENT_ID` is filled in there.

**Try it locally:** run `pnpm dev:app` and open `http://localhost:8790/a/xxxxxxxxxxxxxxxxxxxx` in Chrome or Firefox. Safari refuses secure cookies on `localhost`. After signing in, "Artifact not found" with your email address on it is the expected result.

## 6. Check it

```sh
AUTHKIT=<name>.authkit.app
CLIENT_ID=client_...

curl -sSf "https://$AUTHKIT/.well-known/oauth-authorization-server" | jq '{issuer, jwks_uri, client_id_metadata_document_supported, registration_endpoint}'
curl -sSf "https://$AUTHKIT/oauth2/jwks" | jq '.keys | length'
curl -sSf "https://api.workos.com/sso/jwks/$CLIENT_ID" | jq '.keys | length'

# Open this in a private window and sign in with a test address.
# For staging, use redirect_uri=http%3A%2F%2Flocalhost%3A8790%2Fauth%2Fcallback and have `pnpm dev:app` running.
echo "https://api.workos.com/user_management/authorize?response_type=code&provider=authkit&client_id=$CLIENT_ID&redirect_uri=https%3A%2F%2Fusepostcard.app%2Fauth%2Fcallback"
```

Expected: `issuer` is `https://<name>.authkit.app`, both key sets have at least one key, and signing in ends at `/auth/callback` with a `code` in the address. The page itself says "Sign-in expired", because the sign-in didn't start at Postcard. The test account then shows up under **Users**.

## 7. Connect Claude Code

No secret goes into the config. If Claude Code still has the old one, remove it first with `claude mcp remove postcard`, because it never offers to sign in while a header is set.

```sh
claude mcp add --scope user --transport http postcard https://usepostcard.app/mcp
claude mcp login postcard
```

The owner's account must be [linked](#8-link-the-owners-account) first, or signing in makes a separate new account, which can't see the owner's artifacts.

**Try it locally:** do step 5 for staging, run `pnpm dev:app`, and use another name:

```sh
claude mcp add --scope user --transport http postcard-local http://localhost:8790/mcp
claude mcp login postcard-local
```

A new account can't create until it is allowed to. On the live site the admin uses the `invite` tool. Locally, set it by hand. The row appears after the first call:

```sh
pnpm --filter @postcard/app exec wrangler d1 execute shard --local \
  --command "UPDATE users SET can_create = 1 WHERE email = '<address in lowercase>'"
```

Access tokens last 5 minutes by default, and Claude Code renews them by itself. To sign out, run `claude mcp logout postcard-local`.

## 8. Link the owner's account

The account `u0000000000000000001` is older than sign-in and owns every artifact from before it. Link it to the owner's WorkOS user once, by hand:

1. As the owner, open `https://usepostcard.app/auth/login?return_to=/a/<artifact id>`, with the ID of one of the owner's artifacts, and sign in. This makes a separate account, which step 3 removes.
2. Find its WorkOS user ID (`user_...`), and check that the address is right:

   ```sh
   pnpm --filter @postcard/app exec wrangler d1 execute shard --remote \
     --command "SELECT id, workos_user_id, email, can_create FROM users"
   ```

3. Move the login over. The statements run together or not at all:

   ```sh
   WORKOS_USER=user_...
   EMAIL=...   # in lowercase
   OWNER=u0000000000000000001
   NEW="(SELECT id FROM users WHERE workos_user_id = '$WORKOS_USER')"
   pnpm --filter @postcard/app exec wrangler d1 execute shard --remote --command "
     UPDATE sessions SET user_id = '$OWNER' WHERE user_id = $NEW;
     UPDATE grants SET user_id = '$OWNER' WHERE user_id = $NEW;
     DELETE FROM users WHERE workos_user_id = '$WORKOS_USER' AND id <> '$OWNER';
     UPDATE users SET workos_user_id = '$WORKOS_USER', email = '$EMAIL' WHERE id = '$OWNER';"
   ```

The owner stays signed in, now as the old account.

## Current setup

Checked on 2026-12-25. Production works without the custom domain, and a test account signed in there with an emailed code.

Client ID Metadata Documents are on in both. In production, Claude Code's client ID reaches the login page.

| Thing | Staging | Production |
|---|---|---|
| Client ID | `client_01MAP3M2H05SKQE34213PGCJNA` | `client_01MAP3M2RRVMTR2P7X6374AS9X` |
| AuthKit domain | `zealous-cello-54-staging.authkit.app` | `trustworthy-menagerie-31.authkit.app` |
