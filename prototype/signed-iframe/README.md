# Signed iframe prototype (ticket 3)

A hard-coded test page for checking DESIGN.md's viewing path in real browsers. Throwaway: tickets 4–7 replace it.

- Open `https://shard.wache.dev/a/proto` (behind Cloudflare Access).
- `?c=proto2` shows the same page on another subdomain, to check its storage is separate.
- `?ttl=60` signs a 60-second token, to check what happens after it expires.

The page runs its checks itself and shows the results in tables. Upload changes with `scripts/proto-upload.sh`, which writes to R2 under `proto/`.

Tokens use a stand-in HMAC key (`PROTO_TOKEN_KEY`, a secret on both Workers). The content Worker serves this page from `/p/<token>/`; real artifacts use `/t/<token>/` with key-pair tokens (tickets 5 and 6).

Inter font: SIL Open Font License 1.1, see `fonts/LICENSE-inter.txt`.
