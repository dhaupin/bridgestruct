---
permalink: discussions/
layout: default
title: Release Posts
description: Release posts for bridgestruct.
---

# Release posts

One post per release, named `announcing-vX.Y.Z.md`, living in `docs/discussions/` beside the changelog it summarizes. The raw markdown is the announcement: view source, copy, strip the frontmatter, post.

## The conventions

- One file per release, named after the version.
- Frontmatter carries `permalink`, `layout`, `title`, `description`, plus `version`; the permalink is `discussions/announcing-vX.Y.Z/` with the trailing slash.
- Write the post against the released version, not the dev tree.
- `npm run lint:docs` gates these pages like every other docs page.

## The index

One row per release post, newest first by version:

| Post | Version | Live |
| --- | --- | --- |
| [Announcing bridgestruct v1.0.1](/bridgestruct/discussions/announcing-v1.0.1/) | 1.0.1 | 2026-12-31 on npm |
| [Announcing bridgestruct v1.0.0](/bridgestruct/discussions/announcing-v1.0.0/) | 1.0.0 | 2026-12-31 on npm |
| [Announcing bridgestruct v0.9.0](/bridgestruct/discussions/announcing-v0.9.0/) | 0.9.0 | 2026-12-30 on npm |
| [Announcing bridgestruct v0.2.0](/bridgestruct/discussions/announcing-v0.2.0/) | 0.2.0 | staged - not on npm yet |

Add a row here for each release post as it ships, newest first.

`1.0.0` was cut on 2026-12-31: the tag is `v1.0.0`, npm serves it as `latest`, and the release carries the tarball it published. Its post and its row landed together, which is what the gate requires.

`check-discussion` refuses a post with no row, a row with no post, and a `live` cell that is neither `<date> on npm` nor `staged - not on npm yet`.
