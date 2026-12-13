# CLAUDE.md — AIOS App (repo: `aios-app`)

The one-for-all AIOS interface: a standalone Electron app for **operators who never open an editor** — the best of Obsidian (explorer + markdown), Antigravity (real terminals, chords, pickers), and Glass (the panel, Ask, tasks/routines).

> **Naming:** repo + npm package = `aios-app`; built product = **AIOS** (`AIOS.app` / `AIOS.dmg`, appId `com.the-aios.app`, window title "AIOS"). Brand: coral `#ff5d4d` · Inter · deep black. *Glass, not engine* is the architecture principle (real `claude` CLI + real vault, never reimplemented) — no longer the product name.

**Glass, not engine.** The engines are the `claude` CLI (running in real PTYs) and the AIOS vault. The shell owns only: the window, the service bridge, the viewers. Never reimplement what the AIOS or Claude Code already does.

## Before you open an issue or a PR

Read [The-AIOS/aios → CONTRIBUTING.md](https://github.com/The-AIOS/aios/blob/main/CONTRIBUTING.md) first, then this repo's [`CONTRIBUTING.md`](./CONTRIBUTING.md).

- Search open and recently closed issues and PRs across The-AIOS org, and check the [work in flight](https://github.com/search?q=org%3AThe-AIOS+is%3Aopen+label%3A%22status%3A+in-progress%22&type=issues): issues labelled `status: in-progress`, and open or draft PRs. The labels are the only status source. If something matches, comment there instead.
- Right repo: the App's UI, its main process and how it fulfils the spawn inbox belong in `aios-app`. The other surface lives in `aios-glass`. Agents, skills, commands, hooks and templates go to `aios`.
- Issue titles read `Area: what changes`, with no type prefix.
- No internal tracking keys or personal names in commit messages, PR titles, PR bodies or issue comments.

## Architecture
- `src/main/` — Electron main: window + PTY host (node-pty) + (next) service bridge IPC
- `src/preload/` — the `glassShell` API exposed to renderers
- `renderer/` — the workbench page: panel (left) + terminal grid (right); explorer + viewers next
- `packages/core/` — `@the-aios/surface-core`, the package the App and Glass both run (the bus protocol and the pure rules around it). A workspace here; it is published to npm only from The-AIOS/surface-core. Its own README says how it is built, tested and versioned. A change both surfaces must see is made there, never in a copy.
- **The pulse is native** (renderer/app.js renders PanelHost's feed — the iframe era ended 2026-06-11)
- **Action cards** in the pulse (Start · Daily · Quick · Workspaces · About you · Reports) reach parity with the extension's Home; each click reuses a renderer flow that already exists (pickers, ritual-in-primary, ingest, reports)
- **Plugins** (`aios.ts` pluginCatalog/installedPlugins/knownMarketplaces → `openPluginsTab`): glass over `claude plugin`. Reads `~/.claude/plugins/{installed_plugins,known_marketplaces}.json`; installs/updates run the real CLI in a visible terminal. Catalog is the curated front shelf of the-aios.org/plugins (Partner Network: plugins + credentials); `status:'soon'` entries never offer a live install
- Viewers render; **Obsidian edits** (editing is a later, deliberate gate)

## Commands
- `npm start` — compile + launch
- `npm run smoke` — SIX gates: window · pty · state · workbench · pulse · theme (also run against the packaged app)
- `npm test` — unit suite over a fixture vault
- `npm run dist` — unsigned universal `.dmg` (Apple Silicon + Intel, from `build.mac.target`)
- `npm test -w @the-aios/surface-core` — the shared package's own suite (also part of `npm test`)
- `npm run sync-core` — refresh `src/core/sort.ts` from aios-glass, the one shared file not yet in the package
- `npm run rebuild` — rebuild node-pty after an Electron version bump

## Discipline
- Conventional Commits; no teammate names in narrative
- **No-leaks**: no personal paths/handles in code or docs beyond `~/aios` convention; repo goes public only after a no-leaks pass
- Tested like the extension: unit (pure logic) + smoke (boot gates) + e2e happy path
