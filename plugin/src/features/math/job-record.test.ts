import { expect, test } from 'bun:test'
import { noteJobAnswer, recordingJobs } from './job-record'

/*
	Recording the jobs a calculation used: nothing kept outside a recording, and a recording inside another
	(a cell worked out while a note's answer is) seen by both.
*/

const job = (fn: string) => ({ fn, args: [], answer: 1 })

test('jobs answered outside a recording are not kept', () => {
	noteJobAnswer(job('before'))
	const { value, jobs } = recordingJobs(() => {
		noteJobAnswer(job('inside'))
		return 'done'
	})
	noteJobAnswer(job('after'))
	expect(value).toBe('done')
	expect(jobs.map((recorded) => recorded.fn)).toEqual(['inside'])
})

test('an inner recording keeps its own jobs, and the outer one sees them too', () => {
	let inner: string[] = []
	const outer = recordingJobs(() => {
		noteJobAnswer(job('outer'))
		inner = recordingJobs(() => noteJobAnswer(job('inner'))).jobs.map((recorded) => recorded.fn)
	})
	expect(inner).toEqual(['inner'])
	expect(outer.jobs.map((recorded) => recorded.fn)).toEqual(['outer', 'inner'])
})

test('a recording ends even when its calculation throws', () => {
	expect(() =>
		recordingJobs(() => {
			throw new Error('boom')
		})
	).toThrow('boom')
	const { jobs } = recordingJobs(() => noteJobAnswer(job('later')))
	expect(jobs).toHaveLength(1)
})
