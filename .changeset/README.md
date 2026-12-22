# Changesets

Every change that should reach a release gets a changeset: a small file here naming the packages it changes and
how (patch, minor or major), with one line on what changed. Run `bun changeset` and answer its questions, or write
the file by hand:

```md
---
"@oxidian/app": patch
---

Reminders wake a locked phone.
```

When a changeset lands on `next`, the **Version** workflow (`.github/workflows/version.yml`) raises those
packages, and every package that depends on them, writes their `CHANGELOG.md`, and commits "Version packages".
`bun run version` raises and writes the same files locally, without committing or starting a release.

Never raise a version by hand. `scripts/versions.ts` copies each package.json version into the file its build
reads, and its test fails when the two disagree:

| Package               | Copied into                                                         | Released by                             |
| --------------------- | ------------------------------------------------------------------- | --------------------------------------- |
| `@oxidian/app`        | `app/src-tauri/tauri.conf.json`                                     | "Companion app release" workflow, by hand |
| `@oxidian/plugin`     | `plugin/manifest.json`, `manifest.json`, `versions.json`            | `bun plugin/scripts/release.ts`, by hand |
| `@oxidian/server`     | `SERVER_VERSION` in `packages/protocol/src/index.ts`                | "Server release", started by Version    |
| `@oxidian/installer`  | `installer/Cargo.toml`, `installer/Cargo.lock`                      | "Setup program release" workflow, by hand |
| `@oxidian/relay`      | nothing                                                             | "Push relay deploy", on relay pushes    |

A change to a shared package under `packages/` needs a changeset for that package only: the app, plugin and
server that use it are raised with it. That goes by `dependencies` alone: a package built into another belongs there,
never in `devDependencies` (the server hands out `@oxidian/cli`, so a fix there is a server release).
