import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { BULL_UNITS } from './logo-geometry'

describe("the logo's bull", () => {
	test('every picture of the bull is drawn in the units the logo places it by', async () => {
		for (const name of ['oxidian-bull.svg', 'oxidian-bull-gold.svg', 'oxidian-bull-horns.svg']) {
			const svg = await Bun.file(join(import.meta.dir, '../assets', name)).text()
			const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1]
			expect({ name, viewBox }).toEqual({ name, viewBox: `0 0 ${BULL_UNITS.width} ${BULL_UNITS.height}` })
		}
	})
})
