### Added

- coreforge owns the shell: the landing at bridgestruct.creadev.org, the docs at docs.creadev.org/bridgestruct, and the publish and release lanes, with one identity in site.config.js deriving the docs config, the theme projection and the webmanifest through `npm run sync`.
- `labs/prd-bridgestruct.md`: the goal, the non-goals, the layer law, the per-endpoint poll and idle design, and the future wins with their triggers.
- `docs/discussions/announcing-v0.2.0.md`: the release post for 0.2.0.

### Changed

- `docs/` is a Jekyll site on the shared freestruct lane: the shell's reference pages stay, the landing sample pages are gone, and `docs/index.md` remains this project's page.
- `npm test` is `node --test test/*.test.ts` (unquoted, so the shell's test-reach gate can follow the glob), `web/` and its lockfile are committed, and the npm tarball no longer carries `docs/`.
