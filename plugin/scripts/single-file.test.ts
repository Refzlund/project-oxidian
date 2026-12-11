import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strayFiles } from './single-file'

let dir = ''

afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A build output folder holding the given files. */
async function outDir(files: string[]) {
	dir = mkdtempSync(join(tmpdir(), 'oxidian-dist-'))
	for (const file of files) await Bun.write(join(dir, file), '')
}

describe('strayFiles', () => {
	test('a build of main.js alone has none', async () => {
		await outDir(['main.js'])
		expect(strayFiles(dir)).toEqual([])
	})

	test('names every other file, in any folder, of any kind', async () => {
		await outDir(['main.js', 'planted-CSMRCRVg.cjs', 'assets/mathjs-1a2b.js', 'x.mjs', 'style.css', 'logo.svg', '.hidden'])
		expect(strayFiles(dir)).toEqual(['.hidden', 'assets/mathjs-1a2b.js', 'logo.svg', 'planted-CSMRCRVg.cjs', 'style.css', 'x.mjs'])
	})
})
