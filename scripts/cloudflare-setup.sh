#!/usr/bin/env bash
# Cloudflare setup for Postcard (ticket 2). See docs/cloudflare-setup.md.
#
# Idempotent: every step looks for what it would create and reuses it, so the
# script can be run again safely. --dry-run makes read-only API calls and
# prints the writes it would make.
#
# Steps (d1, r2, and dns run by default):
#   d1       Create the D1 database ($D1_NAME, default "shard").
#   r2       Create the private R2 bucket ($R2_BUCKET, default "shard-files"), with
#            a lifecycle rule that deletes everything under uploads/ after a day.
#   dns      Create the proxied wildcard record  AAAA *.$CONTENT_DOMAIN -> 100::
#            in the content zone, and check that $APP_HOSTNAME has no DNS
#            record that would block a Worker custom domain.
#   access   (opt-in, off since ticket 24) Create (or update) a reusable Access allow policy for $OWNER_EMAIL
#            and a self-hosted Access application on $APP_HOSTNAME/a and
#            $APP_HOSTNAME/a/*. /mcp and everything else stays outside it.
#   workers  (opt-in, run after both Workers are deployed) turn off workers.dev
#            and preview URLs for both Workers. The wrangler configs should
#            already do this (workers_dev = false, preview_urls = false); this
#            is a belt-and-braces check.
#
# Not done here, on purpose:
#   - Adding the zone / buying the domain (dashboard, by hand).
#   - Worker routes and the custom domain. They live in the wrangler configs
#     and are created by `wrangler deploy`; creating them here as well would
#     fight with wrangler.
#
# Minimal API token permissions (Dashboard > My Profile > API Tokens > Create
# Custom Token; the dashboard says "Edit", the API reference says "Write"):
#   Account  D1                            Edit
#   Account  Workers R2 Storage            Edit
#   Account  Access: Apps and Policies     Edit
#   Account  Workers Scripts               Edit   (only for the "workers" step)
#   Zone     DNS                           Edit   (zone: pointer.ink only)
#   Zone     DNS                           Read   (zone: usepostcard.app, only if APP_ZONE_ID is set)
# Restrict "Account Resources" to your account and "Zone Resources" to those two
# zones. Give the token a short TTL and delete it when you are done.
#
# Environment:
#   CLOUDFLARE_API_TOKEN   required
#   CLOUDFLARE_ACCOUNT_ID  required
#   CONTENT_ZONE_ID        required for "dns"     (zone ID of pointer.ink)
#   APP_ZONE_ID            optional for "dns"     (zone ID of usepostcard.app; enables the conflict check)
#   OWNER_EMAIL            required for "access"
#   CONTENT_DOMAIN         default pointer.ink
#   APP_HOSTNAME           default usepostcard.app
#   D1_NAME                default shard
#   R2_BUCKET              default shard-files
#   APP_WORKER             default shard-app       (must match ticket 1's wrangler "name")
#   CONTENT_WORKER         default shard-content   (must match ticket 1's wrangler "name")
#   ACCESS_APP_NAME        default "Shard wrapper"
#   ACCESS_POLICY_NAME     default "Shard owner only"
#   ACCESS_SESSION         default 24h
#
# Usage:
#   scripts/cloudflare-setup.sh [--dry-run] [step ...]
#   scripts/cloudflare-setup.sh --dry-run            # plan d1 r2 dns
#   scripts/cloudflare-setup.sh                      # apply d1 r2 dns
#   scripts/cloudflare-setup.sh workers              # after both Workers are deployed
#
# Requires: bash, curl, jq.

set -euo pipefail

API="${CF_API_BASE:-https://api.cloudflare.com/client/v4}"  # override only for testing
DRY_RUN=0
STEPS=()

CONTENT_DOMAIN="${CONTENT_DOMAIN:-pointer.ink}"
APP_HOSTNAME="${APP_HOSTNAME:-usepostcard.app}"
D1_NAME="${D1_NAME:-shard}"
R2_BUCKET="${R2_BUCKET:-shard-files}"
APP_WORKER="${APP_WORKER:-shard-app}"
CONTENT_WORKER="${CONTENT_WORKER:-shard-content}"
ACCESS_APP_NAME="${ACCESS_APP_NAME:-Shard wrapper}"
ACCESS_POLICY_NAME="${ACCESS_POLICY_NAME:-Shard owner only}"
ACCESS_SESSION="${ACCESS_SESSION:-24h}"

usage() {
  sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
}

log()  { printf '%s\n' "$*" >&2; }
step() { printf '\n== %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

need_env() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "$name is not set"
  done
}

# api METHOD PATH [JSON_BODY]
# Prints the response body. Exits on transport errors or "success": false.
# Set ALLOW_404=1 to return status 44 instead of exiting on HTTP 404.
api() {
  local method="$1" path="$2" body="${3:-}"
  local out code
  out="$(mktemp)"
  local args=(-sS -o "$out" -w '%{http_code}' -X "$method" -H 'Content-Type: application/json')
  [[ -n "$body" ]] && args+=(--data "$body")
  # The token goes in through a curl config on a pipe, so it never shows in `ps`.
  code="$(curl -K <(printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN") \
    "${args[@]}" "$API$path")" || { rm -f "$out"; die "request failed: $method $path"; }
  if [[ "$code" == 404 && "${ALLOW_404:-0}" == 1 ]]; then
    rm -f "$out"
    return 44
  fi
  if [[ "$code" != 2* ]] || [[ "$(jq -r '.success // false' "$out" 2>/dev/null)" != true ]]; then
    log "Cloudflare API error: $method $path (HTTP $code)"
    jq -c '.errors // .' "$out" >&2 2>/dev/null || cat "$out" >&2
    rm -f "$out"
    exit 1
  fi
  cat "$out"
  rm -f "$out"
}

# write METHOD PATH JSON_BODY: like api, but only prints the call in dry-run.
write() {
  if (( DRY_RUN )); then
    log "[dry-run] $1 $2"
    [[ -n "${3:-}" ]] && jq . <<<"$3" >&2
    echo '{"success":true,"result":{}}'
  else
    api "$@"
  fi
}

urlencode() { jq -rn --arg v "$1" '$v|@uri'; }

# ---------------------------------------------------------------- d1
do_d1() {
  step "D1 database '$D1_NAME'"
  local id
  id="$(api GET "/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database?name=$(urlencode "$D1_NAME")" |
    jq -r --arg n "$D1_NAME" '[.result[] | select(.name == $n)][0].uuid // empty')"
  if [[ -n "$id" ]]; then
    log "exists: database_id = $id"
  else
    id="$(write POST "/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database" \
      "$(jq -cn --arg n "$D1_NAME" '{name: $n}')" | jq -r '.result.uuid // "<new id>"')"
    log "created: database_id = $id"
  fi
  log "-> put database_id = \"$id\" in apps/app's wrangler config (binding for D1)."
}

# ---------------------------------------------------------------- r2
do_r2() {
  step "R2 bucket '$R2_BUCKET'"
  local rc=0
  ALLOW_404=1 api GET "/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets/$R2_BUCKET" >/dev/null || rc=$?
  if (( rc == 0 )); then
    log "exists"
  elif (( rc == 44 )); then
    write POST "/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets" \
      "$(jq -cn --arg n "$R2_BUCKET" '{name: $n}')" >/dev/null
    log "created (private: no r2.dev URL and no custom domain unless you add one)"
  else
    exit "$rc"
  fi

  # The API replaces all rules at once, so the bucket's other rules are sent back too.
  local lifecycle="/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets/$R2_BUCKET/lifecycle" current rules rule
  rule='{"id":"Delete uploads after a day","enabled":true,"conditions":{"prefix":"uploads/"},
    "deleteObjectsTransition":{"condition":{"type":"Age","maxAge":86400}}}'
  if (( DRY_RUN && rc == 44 )); then
    log "[dry-run] would add the lifecycle rule for uploads/ to the new bucket"
  else
    current="$(api GET "$lifecycle")"
    rules="$(jq -c '.result.rules // []' <<<"$current")"
    if jq -e --argjson r "$rule" 'any(.[]; .enabled and .conditions.prefix == "uploads/"
        and .deleteObjectsTransition.condition == $r.deleteObjectsTransition.condition)' <<<"$rules" >/dev/null; then
      log "lifecycle rule for uploads/ exists"
    else
      write PUT "$lifecycle" \
        "$(jq -c --argjson r "$rule" '{rules: (map(select(.id != $r.id)) + [$r])}' <<<"$rules")" >/dev/null
      log "lifecycle rule added: uploads/ is deleted after a day"
    fi
  fi
  log "-> put bucket_name = \"$R2_BUCKET\" in both wrangler configs (binding for R2)."
}

# ---------------------------------------------------------------- dns
do_dns() {
  need_env CONTENT_ZONE_ID
  local name="*.$CONTENT_DOMAIN"
  step "DNS: proxied AAAA $name -> 100:: (zone $CONTENT_DOMAIN)"

  local zone
  zone="$(api GET "/zones/$CONTENT_ZONE_ID" | jq -r '.result.name')"
  [[ "$zone" == "$CONTENT_DOMAIN" ]] || die "CONTENT_ZONE_ID is zone '$zone', expected '$CONTENT_DOMAIN'"

  local records
  records="$(api GET "/zones/$CONTENT_ZONE_ID/dns_records?name.exact=$(urlencode "$name")" | jq -c '.result')"
  if jq -e 'map(select(.type == "AAAA" and .content == "100::" and .proxied == true)) | length > 0' <<<"$records" >/dev/null; then
    log "exists"
  elif jq -e 'length > 0' <<<"$records" >/dev/null; then
    log "other records already use $name; fix them by hand, this script will not overwrite them:"
    jq -r '.[] | "  \(.type) \(.name) -> \(.content) proxied=\(.proxied)"' <<<"$records" >&2
    exit 1
  else
    write POST "/zones/$CONTENT_ZONE_ID/dns_records" \
      "$(jq -cn --arg n "$name" '{type: "AAAA", name: $n, content: "100::", proxied: true, ttl: 1,
        comment: "Shard content Worker (route *.pointer.ink/*). Originless placeholder."}')" >/dev/null
    log "created"
  fi

  if [[ -n "${APP_ZONE_ID:-}" ]]; then
    step "DNS: check $APP_HOSTNAME is free for a Worker custom domain"
    records="$(api GET "/zones/$APP_ZONE_ID/dns_records?name.exact=$(urlencode "$APP_HOSTNAME")" | jq -c '.result')"
    if jq -e 'length == 0' <<<"$records" >/dev/null; then
      log "free: wrangler deploy will create the record and certificate"
    else
      log "existing records on $APP_HOSTNAME (a CNAME blocks the custom domain; remove it by hand if it is not the Worker's):"
      jq -r '.[] | "  \(.type) \(.name) -> \(.content) proxied=\(.proxied)"' <<<"$records" >&2
    fi
  else
    log "(APP_ZONE_ID not set: skipping the $APP_HOSTNAME conflict check)"
  fi
}

# ---------------------------------------------------------------- access
do_access() {
  need_env OWNER_EMAIL
  local acct="/accounts/$CLOUDFLARE_ACCOUNT_ID/access"

  step "Access policy '$ACCESS_POLICY_NAME' (allow $OWNER_EMAIL only)"
  local policy_body policy_id
  policy_body="$(jq -cn --arg n "$ACCESS_POLICY_NAME" --arg e "$OWNER_EMAIL" --arg s "$ACCESS_SESSION" \
    '{name: $n, decision: "allow", include: [{email: {email: $e}}], session_duration: $s}')"
  policy_id="$(api GET "$acct/policies?per_page=1000" |
    jq -r --arg n "$ACCESS_POLICY_NAME" '[.result[] | select(.name == $n)][0].id // empty')"
  if [[ -n "$policy_id" ]]; then
    write PUT "$acct/policies/$policy_id" "$policy_body" >/dev/null
    log "exists ($policy_id), rules set to: allow $OWNER_EMAIL"
  else
    policy_id="$(write POST "$acct/policies" "$policy_body" | jq -r '.result.id // "<new policy id>"')"
    log "created ($policy_id)"
  fi

  step "Access application '$ACCESS_APP_NAME' on $APP_HOSTNAME/a and $APP_HOSTNAME/a/*"
  # "/a/*" does not match "/a" itself, so both destinations are listed.
  local app_body app_id
  app_body="$(jq -cn --arg n "$ACCESS_APP_NAME" --arg h "$APP_HOSTNAME" --arg s "$ACCESS_SESSION" --arg p "$policy_id" '{
      name: $n,
      type: "self_hosted",
      domain: "\($h)/a",
      destinations: [
        {type: "public", uri: "\($h)/a"},
        {type: "public", uri: "\($h)/a/*"}
      ],
      session_duration: $s,
      app_launcher_visible: false,
      policies: [{id: $p, precedence: 1}]
    }')"
  app_id="$(api GET "$acct/apps" |
    jq -r --arg n "$ACCESS_APP_NAME" '[.result[] | select(.name == $n)][0].id // empty')"
  if [[ -n "$app_id" ]]; then
    write PUT "$acct/apps/$app_id" "$app_body" >/dev/null
    log "exists ($app_id), settings re-applied"
  else
    app_id="$(write POST "$acct/apps" "$app_body" | jq -r '.result.id // "<new app id>"')"
    log "created ($app_id)"
  fi
  if (( ! DRY_RUN )); then
    local aud
    aud="$(api GET "$acct/apps/$app_id" | jq -r '.result.aud // empty')"
    log "-> Application Audience (AUD) tag: $aud (nothing uses it now; see docs/cloudflare-setup.md)."
  fi
  log "-> /mcp, / and every path outside /a stay outside Access."
}

# ---------------------------------------------------------------- workers
do_workers() {
  local w
  for w in "$APP_WORKER" "$CONTENT_WORKER"; do
    step "Worker '$w': workers.dev and preview URLs off"
    local rc=0 cur
    cur="$(ALLOW_404=1 api GET "/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$w/subdomain")" || rc=$?
    if (( rc == 44 )); then
      log "Worker '$w' not found; deploy it first (or set APP_WORKER / CONTENT_WORKER)"
      exit 1
    elif (( rc != 0 )); then
      exit "$rc"
    fi
    if jq -e '.result.enabled == false and .result.previews_enabled == false' <<<"$cur" >/dev/null; then
      log "already off"
    else
      write POST "/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$w/subdomain" \
        '{"enabled":false,"previews_enabled":false}' >/dev/null
      log "turned off (also set workers_dev = false and preview_urls = false in its wrangler config, or the next deploy may turn them back on)"
    fi
  done
}

# ---------------------------------------------------------------- main
while (( $# )); do
  case "$1" in
    -n|--dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    d1|r2|dns|access|workers) STEPS+=("$1") ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
  shift
done
(( ${#STEPS[@]} )) || STEPS=(d1 r2 dns)

command -v curl >/dev/null || die "curl is required"
command -v jq >/dev/null || die "jq is required"
need_env CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID

(( DRY_RUN )) && log "DRY RUN: reads only, no changes will be made."

for s in "${STEPS[@]}"; do
  "do_$s"
done
log ""
log "Done: ${STEPS[*]}"
