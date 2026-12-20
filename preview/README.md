# Orderflow preview

Copies of the plugin pages wired to the WMS Orderflow API instead of Google Apps Script, for trying the
WMS integration without touching the live boards.

- `wms-bridge.js` answers the pages' `cloud(fn, args)` calls from `/api/orderflow/...` on the same server.
- `build.py` copies only the pages already wired (`WIRED` in build.py), adds the red **TEST** bar, and stops
  if any Apps Script address is left in the output.
- Deployed on the test WMS host by `onuswms-backend/testenv/deploy_orderflow_preview.sh` at `/orderflow/`.
- Sign in with an Orderflow key of the test WMS (`php artisan orderflow:key "Intake preview" ONUS-ONT --write`).

The live pages on GitHub Pages, `Code.gs` and the Sheets are not changed by this branch.
