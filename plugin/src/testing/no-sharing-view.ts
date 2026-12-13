/*
	──────────────────────────────
	   No Sharing view in this test
	──────────────────────────────
	Import this BEFORE `features/sync/index` in a test that builds a real `SyncController` but never opens the
	Sharing view. It stands in for `sharing/modal`, the one module that pulls the view's Svelte files in.

	→ GOTCHA: Bun keeps one copy of each module for the whole test run. `sharing-view.test.ts` compiles the view's
	  `.svelte.ts` files for the browser as they load; if a controller test loads them first through the normal
	  build, that copy is the one it gets, and it fails with `rune_outside_svelte`, though it passes on its own.
*/

import { mock } from 'bun:test'
import { join } from 'node:path'

mock.module(join(import.meta.dir, '..', 'features', 'sync', 'sharing', 'modal.ts'), () => ({
	// The real value: the settings' rules editor and the Sharing feature compare the server's version with it.
	SHARING_SERVER: '0.1.23',
	SharingModal: class {
		open() {}
	},
	sharingPorts: () => null
}))
