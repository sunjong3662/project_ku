# Third-party notices

## Start Bootstrap — SB Admin

- Version: 7.0.7
- Repository: https://github.com/StartBootstrap/startbootstrap-sb-admin
- Source commit: `adde34b9616b9840c4da756323131f59ac445090`
- License: MIT; full notice is retained in `public/vendor/sb-admin/LICENSE`.
- Copyright: 2013–2023 Start Bootstrap LLC

The page structure is adapted from these original HTML files at the pinned commit:

- https://github.com/StartBootstrap/startbootstrap-sb-admin/blob/adde34b9616b9840c4da756323131f59ac445090/dist/index.html
- https://github.com/StartBootstrap/startbootstrap-sb-admin/blob/adde34b9616b9840c4da756323131f59ac445090/dist/login.html

The original fixed navbar, sidebar, page-content wrapper, card/table layout,
floating form fields and authentication-card layout were split into EJS views.
Labels and links were replaced with Project KU routes and user-owned project
data. Demo charts, sample employee data, search, account-registration links,
Font Awesome and external CDN dependencies were removed. Color and content
adjustments are separate in `public/css/project-ku.css`.

These vendor files are retained unchanged from that commit:

- `public/vendor/sb-admin/css/styles.css`
- `public/vendor/sb-admin/js/scripts.js`

## Bootstrap

The original SB Admin stylesheet includes Bootstrap 5.2.3.

- Repository: https://github.com/twbs/bootstrap
- Source license: https://github.com/twbs/bootstrap/blob/v5.2.3/LICENSE
- License: MIT; full notice is retained in
  `public/vendor/sb-admin/BOOTSTRAP-LICENSE`.
- Copyright: 2011–2022 The Bootstrap Authors

The vendor stylesheet retains its original Bootstrap copyright header.
No additional Bootstrap JavaScript components are used; sidebar toggling uses
the original SB Admin script.
