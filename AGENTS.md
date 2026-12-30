# AGENTS.md

Repository memory for agents working on **bridgestruct**.

## What this is

A bridge structure for connecting agent frames. Stack and architecture are not
finalized yet — the initial project content is being seeded by the seeder agent.

## Current state

- Branch of record for work: `staging` (remote `origin/staging`; `main` tracks the same commit).
- Baseline files only: `README.md`, `LICENSE`, `.gitignore`, `AGENTS.md`.
- No build system, tests, or source layout yet. Do not assume a language or
  framework until the seed lands.

## Toolchain available in this sandbox

| Tool   | Version / path        |
| ------ | --------------------- |
| Python | 3.13 (`/usr/local/bin/python`), `uv` at `/usr/bin/uv` |
| Node   | 24 (`npm` 12)         |
| Docker | available             |
| Go / Rust | not installed      |

## Conventions

- Keep changes minimal and focused; do not introduce scaffolding the seed does not call for.
- Do not commit `.env` files, secrets, or generated build output.
- Update this file when real build/test/lint commands exist.

## Workflow notes

- Commits: use existing repo git identity (`dhaupin`), add
  `Co-authored-by: openhands <openhands@all-hands.dev>`.
- Do not push to the remote or open PRs unless explicitly asked.
