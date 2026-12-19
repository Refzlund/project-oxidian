/*
	──────────────────────────────
	  Obsidian's module, in tests
	──────────────────────────────
	Loaded before every test file (`bunfig.toml` `preload`). The `obsidian` package has no code to
	run, so test files stand in for it with `mock.module('obsidian', …)`. This first stand-in gives
	every name a test file's stand-in uses a harmless value (`obsidian-stand-ins.ts`), for the files
	that make none of their own; a file whose own leaves names out spreads the same names first, as
	bun ≥ 1.5 reads a file's stand-in as the whole module (see that file).

	→ GOTCHA: a new name in a test file's `mock.module('obsidian', …)` must be added to
	  `obsidianStandIns` too. On bun 1.4.5 a file that doesn't run first otherwise fails with "Export
	  named … not found": it fixed a module's export NAMES the first time it was imported.
*/

import { mock } from 'bun:test'
import { obsidianStandIns } from './obsidian-stand-ins'

// (A copy: a test writing to the module it imported changes the object the factory returned.)
mock.module('obsidian', () => ({ ...obsidianStandIns }))
await import('obsidian')
