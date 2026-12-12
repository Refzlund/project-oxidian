import { afterEach, describe, expect, test } from 'bun:test'
import { mathJobsFixture } from '../math/jobs-fixture'
import type { Resolver } from '../variables/expression'
import { resolveData } from './resolve-data'

/*
	A chart's typed cells whose expressions run maths jobs: working them out stops at the first answer
	still being worked out, so a drawing asks for one new answer, not one per cell at once.
*/

const note: Resolver = { variable: (name) => (name === 'a' ? { value: 1 } : { error: `no $${name}` }), reference: () => ({ error: 'none' }) }
const rows = [['$a * MATHJS.EVALUATE("2")', '$a * MATHJS.EVALUATE("3")', '7']]

let engine: ReturnType<typeof mathJobsFixture>
afterEach(() => engine.dispose())

describe('a chart’s cells waiting for answers', () => {
	test('stop at the first one: later expressions wait too, and plain cells are read as ever', async () => {
		engine = mathJobsFixture()
		const read = () => resolveData({ rows }, { position: 0, resolverAt: () => note })
		const first = read()
		expect(first).toEqual({
			table: { rows: [[null, null, 7]] },
			problems: [0, 1].map((column) => ({ row: 0, column, message: 'Working on the answer…' }))
		})
		engine.start()
		expect(engine.sent()).toEqual(['mathjs.evaluate("2")'])
		// (Not merely queued behind it: the cache was asked for that one answer alone.)
		expect(engine.jobs.size).toBe(1)

		await engine.answer('2')
		expect(read()).toMatchObject({ table: { rows: [[2, null, 7]] } })
		engine.start()
		expect(engine.sent()).toHaveLength(2)
	})
})
