# Deploy bridgestruct

## The landing (Cloudflare Pages)

Create a Pages project connected to https://github.com/dhaupin/bridgestruct. Use:

- Framework preset: None (or Vite)
- Root directory: `web` (lowercase; `Web` is a different directory)
- Build command: `npm run build`
- Build output directory: `dist`
- Node version: 24 (this package's `engines`)

The build runs `prestruct build`: it prerenders every route into `dist/`, writes `dist/robots.txt` from the `robots` block in `site.config.js`, and bakes the 404. Set the custom domain in the Pages project (the canonical URL is https://bridgestruct.creadev.org).

An external web app replaces those three values with its own `web.root`, `web.build` and `web.dist` from `site.config.js` - or one Pages project per `web.apps` root; coreforge reads the same fields for its output audits.

## The docs (GitHub Pages, the shared freestruct lane)

`.github/workflows/docs-deploy.yml` calls the family's shared docs lane. Set the Pages source to GitHub Actions once, set the custom domain (https://docs.creadev.org), and let the workflow build and deploy on main and staging. The docs baseurl is generated from `site.config.js` into `docs/_config.yml`; run `npm run sync` before committing an identity change.

## The branch flow

`staging` is the integration branch: features cut from `staging`, PR into
`staging`, merge commit when CI is green. `main` only receives promotions from
`staging`. `staging-ff-sync.yml` fast-forwards `staging` to `main` after a
promotion, and restores the branch if it is ever deleted - it cannot prevent a
delete, only the owner can, by restricting deletion of `staging`.

## The first release

1. `npm install` and, for the landing, `npm install --prefix web`; both lockfiles
   are committed. `ci.yml` runs the package gate; `test.yml` runs the site
   battery beside it.
2. `npm run check` and `npx coreforge doctor` locally. Both must pass before a
   tag.
3. `publish.yml` is rendered from `site.config.js`'s `release` line and runs on
   `workflow_dispatch` only: `mode: dry-run` builds and checks every declared
   registry and publishes nothing, `publish` cuts, `verify-only` re-runs the
   trust ladder against what is already served. Arming the tag trigger is
   `coreforge publish declare --tag-trigger`, a deliberate step, not a default.

### What only the owner can do

- **A Cloudflare Pages project** connected to this repo, with the landing
  settings above, and the custom domain `bridgestruct.creadev.org`.
- **A GitHub Pages source** for the docs: Settings -> Pages -> Source: GitHub
  Actions, custom domain `docs.creadev.org`. The docs lane is the family's
  shared `freestruct` workflow, already called by `docs-deploy.yml`.
- **The npm link** for the first cut: on npmjs.com, package Settings ->
  Publishing access -> link this repository. Trusted Publishing (OIDC) needs
  that mapping and needs no token: no `NPM_TOKEN` secret exists in this repo.
- **Branch protection** on `staging` and `main` (require `ci`, require a PR,
  block force-push, restrict deletion of `staging`).
