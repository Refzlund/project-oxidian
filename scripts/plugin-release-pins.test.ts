import { expect, test } from 'bun:test'
import { join } from 'node:path'

/**
 * "Install your vault" names its first plugin release twice: the server's `PHONE_LINK_PLUGIN` (the first plugin sent
 * phone notices) and the app's `MIN_SEED_V2_PLUGIN` (the first plugin that imports a version-2 seed). They are the
 * same release, written once in TypeScript and once in Kotlin, so this pins them equal: when another branch's plugin
 * release takes the number first, both must move together.
 * → GOTCHA: a missing file FAILS here rather than skipping. The repository always holds the app, so a skip would only
 *   ever mean the file moved, and the pin would silently stop guarding anything.
 */
const repo = join(import.meta.dir, '..')
const SERVER = 'server/src/core/people.ts'
const APP = 'app/src-tauri/gen/android/app/src/main/java/com/uidini/oxidian/companion/vault/install/PluginGate.kt'

/**
 * @description The quoted value `pattern` finds in a repository file.
 * @throws Error naming the file when it is missing, or when it doesn't set the value so (moved, renamed or rewritten)
 */
async function constant(path: string, pattern: RegExp): Promise<string> {
	const file = Bun.file(join(repo, path))
	if (!(await file.exists())) throw new Error(`${path} is missing: move this pin with it (plugin-release-pins.test.ts)`)
	const value = pattern.exec(await file.text())?.[1]
	if (!value) throw new Error(`${path} no longer sets ${pattern}: update this pin (plugin-release-pins.test.ts)`)
	return value
}

test("the server's PHONE_LINK_PLUGIN equals the app's MIN_SEED_V2_PLUGIN", async () => {
	const server = await constant(SERVER, /export const PHONE_LINK_PLUGIN = '([^']+)'/)
	const app = await constant(APP, /const val MIN_SEED_V2_PLUGIN = "([^"]+)"/)
	expect(server).toMatch(/^\d+\.\d+\.\d+$/)
	expect(server).toBe(app)
})
