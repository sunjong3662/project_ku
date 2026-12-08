# Third-party notices

## Bootstrap 6

- Version: `6.0.0-alpha.2`, pinned exactly in `package.json` and `package-lock.json`.
- Repository: https://github.com/twbs/bootstrap
- Release tag: https://github.com/twbs/bootstrap/tree/v6.0.0-alpha.2
- Package source commit: `03f96cae5c9f8c66908d684a19ac1ac6897870ab`
- License: MIT. Full notice is retained in `public/vendor/bootstrap/LICENSE`.
- Copyright: Bootstrap Authors and Twitter, Inc., as recorded in the license.

CSS and the ESM JavaScript bundle are served from the installed package's
`dist` directory through `/vendor/bootstrap`. They are not loaded from a CDN.
The JavaScript bundle includes its Floating UI and calendar dependencies.

## Bootstrap official examples

The following source files at `v6.0.0-alpha.2` provide the page structure:

- Dashboard: https://github.com/twbs/bootstrap/blob/v6.0.0-alpha.2/site/src/assets/examples/dashboard/index.astro
- Sidebars: https://github.com/twbs/bootstrap/blob/v6.0.0-alpha.2/site/src/assets/examples/sidebars/index.astro
- List groups: https://github.com/twbs/bootstrap/blob/v6.0.0-alpha.2/site/src/assets/examples/list-groups/index.astro
- Sign-in: https://github.com/twbs/bootstrap/blob/v6.0.0-alpha.2/site/src/assets/examples/sign-in/index.astro

The responsive Drawer navigation, sidebar links, list rows and sign-in
container are adapted into EJS and connected to Project KU routes and data.
The grid, file-earmark, plus-circle and list SVG symbols are copied from
these examples, with their IDs prefixed for this app. Charts, demo data,
unrelated navigation and external scripts are omitted.

Project-specific styles are in `public/css/project-ku.css`.

## Retained legacy files

The original SB Admin 7.0.7 files remain under `public/vendor/sb-admin`
but are no longer referenced by the current views. Their MIT licenses and
Bootstrap 5.2.3 copyright notices are preserved.

- Repository: https://github.com/StartBootstrap/startbootstrap-sb-admin
- Source commit: `adde34b9616b9840c4da756323131f59ac445090`
- Notices: `public/vendor/sb-admin/LICENSE` and `BOOTSTRAP-LICENSE`.
