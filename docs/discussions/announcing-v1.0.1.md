---
permalink: discussions/announcing-v1.0.1/
layout: default
title: "Announcing bridgestruct v1.0.1"
description: "The good build: no source maps, a root export that answers require, and a publish lane that judges the tarball before the registry can make it immutable."
version: 1.0.1
date: 2026-12-31
---

# Announcing bridgestruct v1.0.1

`1.0.1` is the build to use, and it is what npm serves as `latest`. Two things are true of its tarball that were not true of `1.0.0`: there are no `.map` files in it, and the root export answers `require('bridgestruct')` as well as `import`.

`1.0.0` shipped 38 `dist/**/*.js.map` files and an `exports` map whose root entry carried only an `import` condition. The publish lane's pack ladder refuses both, and at `1.0.0` it read the tarball after the upload. The registry, the provenance and the release asset all passed, so what is on npm is exactly the version that was tagged, and a published version cannot be re-cut. `1.0.0` could not be re-verified or re-cut; the fix rides this one.

## What changed in the lane, not just in the build

The fix in [#39](https://github.com/dhaupin/bridgestruct/pull/39) is the build: no maps are emitted, and `exports["."]` gains a `require` condition beside `import`. What changed here is when the ladder runs. The tree pins coreforge `^1.11.4` and its `publish.yml` is re-rendered from that shell, so the publish job now packs the package and runs the same ladder the verify leg runs - the forbidden suffixes, the `files` set, the identity, the consumer probes and the bin's `--version` - against the packed bytes, before `npm publish`.

The gate needs no registry and no published tag: it packs the tree, so it can refuse first. A tarball with a source map in the `files` set, or a root export with no `require` leg, stops the run while the version is still unpublished and therefore still fixable. The rules are rendered once and shared with the verify leg, so a cut cannot be judged by one set of flags and reported by another.

## What this cut proves

`verify-release --pack` ran against the tarball this tree packs before the tag: 78 entries, nothing forbidden, the identity `bridgestruct@1.0.1`, the consumer probe loading the package through both `require` and `import`, and the installed bin answering `1.0.1`. The lane then runs the same ladder against the served bytes, so the pack the gate judged and the pack the registry serves are the same bytes.

## Adopting the gate

A tree picks it up by moving to coreforge `1.11.4` and re-rendering its lane: `coreforge publish declare`, then `coreforge sync`. A tree that stays on its old render keeps the old lane; the gate is not retroactive, and `1.0.0` is the version that shows why it should have been.
