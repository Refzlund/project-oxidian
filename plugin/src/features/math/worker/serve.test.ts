import { describe, expect, test } from 'bun:test'
import type { JobRequest, JobScope, WorkerMessage } from './protocol'
import { answer, jobTable, serve } from './serve'

describe('jobTable', () => {
	test('merges the job files into one registry', () => {
		const jobs = jobTable([{ 'a.one': () => 1 }, { 'b.two': () => 2 }])
		expect([...jobs.keys()]).toEqual(['a.one', 'b.two'])
	})

	test('refuses two jobs with one name', () => {
		expect(() => jobTable([{ 'a.one': () => 1 }, { 'a.one': () => 2 }])).toThrow('Two maths jobs are named a.one.')
	})
})

describe('answer', () => {
	const jobs = jobTable([
		{
			'test.add': (a: number, b: number) => a + b,
			'test.later': async (x: string) => `${x}!`,
			'test.throws': () => {
				throw new RangeError('too big')
			}
		}
	])

	test("returns the job's value, awaited", async () => {
		expect(await answer(jobs, { id: 1, fn: 'test.add', args: [2, 3] })).toEqual({ type: 'result', id: 1, ok: true, value: 5 })
		expect(await answer(jobs, { id: 2, fn: 'test.later', args: ['x'] })).toEqual({ type: 'result', id: 2, ok: true, value: 'x!' })
	})

	test('turns a throwing job and an unknown job into failed replies', async () => {
		expect(await answer(jobs, { id: 3, fn: 'test.throws', args: [] })).toEqual({ type: 'result', id: 3, ok: false, error: 'too big' })
		expect(await answer(jobs, { id: 4, fn: 'nope', args: [] })).toEqual({
			type: 'result',
			id: 4,
			ok: false,
			error: 'No maths job is named nope.'
		})
	})
})

describe('serve', () => {
	/** A scope that clones what it is sent, as `postMessage` does. */
	function cloningScope() {
		const sent: WorkerMessage[] = []
		const scope: JobScope = { onmessage: null, postMessage: (message) => void sent.push(structuredClone(message)) }
		const request = (data: JobRequest) => scope.onmessage?.({ data })
		return { scope, sent, request }
	}

	test('says it is ready, then answers each request', async () => {
		const { scope, sent, request } = cloningScope()
		serve(scope, jobTable([{ 'test.add': (a: number, b: number) => a + b }]))
		expect(sent).toEqual([{ type: 'ready' }])
		await request({ id: 1, fn: 'test.add', args: [1, 2] })
		expect(sent.at(-1)).toEqual({ type: 'result', id: 1, ok: true, value: 3 })
	})

	test('an answer that cannot be cloned becomes a failed reply rather than silence', async () => {
		const { scope, sent, request } = cloningScope()
		serve(scope, jobTable([{ 'test.fn': () => () => 1 }]))
		await request({ id: 9, fn: 'test.fn', args: [] })
		const reply = sent.at(-1)
		expect(reply).toMatchObject({ type: 'result', id: 9, ok: false })
		expect(reply?.type === 'result' && !reply.ok && reply.error).toStartWith("The answer of test.fn can't be sent back:")
	})
})
