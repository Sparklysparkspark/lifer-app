---
title: Lifer and Beaver builds
description: How one code base builds both desktop apps, and how to run each.
---

# Lifer and Beaver builds

Lifer (Wildlife only) and Beaver (modes the user picks) are two builds of the same code, with the same version and the same release.

|                   | Lifer               | Beaver               |
| ----------------- | ------------------- | -------------------- |
| Identifier        | `app.lifer.desktop` | `app.lifer.beaver`   |
| Settings and data | `~/.lifer`          | `~/.beaver`          |
| Library folder    | `Pictures/Lifer`    | `Pictures/Beaver`    |
| Update feed       | `latest.json`       | `latest-beaver.json` |
| Starting modes    | Wildlife            | General              |

The build is `LIFER_APP_BUILD` (`lifer` or `beaver`), which the Beaver shell sets. Unset or unknown means Lifer, so the Docker image and a plain `npm run dev` are Lifer with no configuration. `appBuild()` and `appName()` in `apps/api/src/lib/appBuild.ts` and `apps/web/src/lib/appBuild.ts` read it; user-facing copy says `{appName}`, never a literal product name.

## Run and build

```bash
npm run desktop:dev            # Lifer
npm run desktop:dev:beaver     # Beaver (the `beaver` Cargo feature and tauri.beaver.conf.json)
npm run desktop:build:beaver   # Beaver installer; `npm run dist -w desktop` builds Lifer's
```

Run a dev Beaver with `HOME` set to a scratch folder so it never writes your real `~/.beaver` or `~/.lifer-family`.

## One app at a time

Both apps use the same local API port, so only one runs. `~/.lifer-family/running.json` records the running app, and opening the other shows a page with Open and Quit and open. Each library's data folder holds `library-owner.json`, and an app never starts its database on a library the other app owns (`apps/desktop/src-tauri/src/family.rs`).

## Tests

Test the Beaver first run with `npm run test:e2e:beaver`, and the other mode sets with `LIFER_TEST_MODES` (see [Testing](./testing.md)). A Lifer build must stay unchanged: its SQL for a Wildlife account is the same as before modes existed.

## Releases

Every release builds both apps on macOS, Windows and Linux. See [Releasing](./releasing.md).
