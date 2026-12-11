import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strayScripts } from './single-file'

let dir = ''

afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A build output folder holding the given files. */
async function outDir(files: string[]) {
	dir = mkdtempSync(join(tmpdir(), 'oxidian-dist-'))
	for (const file of files) await Bun.write(join(dir, file), '')
}

describe('strayScripts', () => {
	test('a build of main.js alone (with its styles) has none', async () => {
		await outDir(['main.js', 'styles.css'])
		expect(strayScripts(dir)).toEqual([])
	})

	test('names every other script, in any folder, as any module kind', async () => {
		await outDir(['main.js', 'planted-CSMRCRVg.cjs', 'assets/mathjs-1a2b.js', 'x.mjs'])
		expect(strayScripts(dir)).toEqual(['assets/mathjs-1a2b.js', 'planted-CSMRCRVg.cjs', 'x.mjs'])
	})
})
