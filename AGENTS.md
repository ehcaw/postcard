# Working on Postcard

Postcard publishes artifacts over MCP and shares them by link. Read [README.md](README.md) for the layout and commands, [DESIGN.md](DESIGN.md) for how it works, and [ISSUES.md](ISSUES.md) for the tickets. For anything visual or any copy, also follow my taste file at `~/.claude/TASTE.md`. Claude Code and OpenCode load it globally; other agents should read it.

## Facts that are easy to get wrong

- **Ports.** `pnpm dev:app` runs on **8790** and `pnpm dev:content` on **8788**. Never use 8787: T3 Code runs there.
- **Domains.** The app is `usepostcard.app` and content is served from `*.pointer.ink`. The content Worker never binds D1.
- **Free tier.** Everything has to fit Cloudflare's free tier. If a change would need the paid plan or eat into the limits (CPU time, R2 storage, requests), say so before building it.
- **Merging to `main` deploys.** The GitHub workflows deploy each Worker whose files changed. The app deploy stops if a D1 migration is pending.
- **Migrations.** Locally: `pnpm --filter @postcard/app exec wrangler d1 migrations apply shard --local`. If a ticket adds a file to `apps/app/migrations/`, say so at the top of the PR summary and give the `--remote` command. It has to run before the merge.
- **Brand and theme.** Follow [artifacts/theme.md](artifacts/theme.md) and [artifacts/brand.md](artifacts/brand.md). Reuse the files in `apps/app/src/brand/`; don't make new copies.
- **Test artifacts.** Publish them as **unlisted**, never public, and delete them when you're done.
- **Subagents and delegates.** Run OpenCode models on the **OpenCode Go subscription** (the `opencode-go/` provider), not the pay-per-use API.

## How we work

### Planning vs building

If I say "plan", "help me think", "walk me through" or "roadmap", don't write code and don't write the plan for me. Ask the open questions as a numbered list so I can answer `1. … 2. …`. Start building only when I say so.

### Before starting a ticket

Tell me in at most 3 plain-English lines what you're going to change and why. Define any term I haven't seen yet (for example "token file" or "signed iframe") in one sentence. If I'd need to do something by hand (a dashboard setting, a migration, a secret), list it now, not halfway through.

### A ticket is done when

1. It's on its own branch. For parallel work, use a worktree under `.claude/worktrees/`.
2. `pnpm check` passes.
3. You ran it locally and tried the actual behavior, not just the tests.
4. A PR is open. Stacked PRs are fine when tickets depend on each other.
5. **A second model reviewed it.** If a cheaper model (DeepSeek, Qwen) wrote the code, run a review with a stronger one (`/code-review`, or an Opus delegate) and fix what it finds *before* handing it to me.
6. The ticket is ticked off in ISSUES.md in the same PR.

### Merging

**Merge it yourself** once all of these are true: the review is clean, CI passes, and the PR doesn't need anything from me. Merging deploys, so the change goes live.

**Stop and ask before merging** if the PR:
- adds a D1 migration,
- needs a secret, dashboard setting or DNS change,
- changes auth, access checks or the content Worker's isolation, or
- is visual and I haven't seen it yet (send a screenshot, or a test artifact I can open on my phone).

Either way, send me **one** message in this shape:

```
PR #N: <title> — merged | waiting on you
What changed: <1–2 lines>
Needs from you: <migration / setting / look at it / nothing>
How to test: <≤3 steps, including the phone if it's visual>
```

Don't ask me "should I make a PR", "should I push" or "should I test it" along the way. Those are part of the job.

### When I ask "what's next" or for status

Read ISSUES.md and ROADMAP.md, run `gh pr list`, and answer in this shape: done since last time, open PRs, the next 1–3 tickets (noting which can run in parallel), and anything waiting on me. Keep it under 10 lines.

### Talking to me

- I'm often on my phone. Keep replies short and lead with the answer.
- No walls of text in PRs, docs or artifacts. Use a picture or a table where it helps.
- If you're unsure what I meant, or a message looks like it came from another thread, ask. Don't guess.

## The project artifact

There's a Postcard artifact covering the product spec, system design and perf benchmarks. When a change alters the architecture, the data model or the formats, say so and offer to update it.
