import { describe, expect, test } from 'bun:test'
import { applyEdits, readLines } from '@oxidian/comments/section'
import { offerClaim, type ClaimDeps } from './claim-local'
import { NotOnDevice } from './hosts/note-comments'

/*
	Offering to claim comments written before sync: only once the device has a person id and the index has read the
	vault, the files listed before anything is written, nothing written unless the person claims, and asked once.
*/

const line = (fields: Record<string, unknown>) => JSON.stringify({ at: '2026-12-12T10:00:00.000Z', ...fields })
const withComments = (...lines: string[]) => `Text\n\n<!-- oxidian-comments\n${lines.join('\n')}\n-->\n`

/** A vault and a person, with every question answered `answer`; records what was asked, written and said. */
function deps(answer: boolean | null, overrides: Partial<ClaimDeps> = {}) {
	const files: Record<string, string> = {
		'A.md': withComments(line({ id: 'tttttt01', type: 'thread', by: 'local', name: 'Ada' }), line({ id: 'mmmmmm01', type: 'message', thread: 'tttttt01', by: 'local', name: 'Ada', text: 'hi' })),
		'B.md': withComments(line({ id: 'tttttt02', type: 'thread', by: 'local', name: 'Bob' })),
		'C.md': 'No comments'
	}
	const asked: { path: string; lines: number }[][] = []
	const written: string[] = []
	const told: string[] = []
	const remembered: string[] = []
	const d: ClaimDeps = {
		identity: () => ({ personId: 'p-ada', name: 'Ada' }),
		paths: () => Object.keys(files),
		read: async (path) => files[path],
		write: async (path, edits) => {
			files[path] = applyEdits(files[path], edits(files[path]))
			written.push(path)
		},
		answered: (personId) => remembered.includes(personId),
		remember: (personId) => void remembered.push(personId),
		ask: async (list) => (asked.push([...list]), answer),
		tell: (message) => void told.push(message),
		...overrides
	}
	return { d, files, asked, written, told, remembered }
}

describe('claiming comments written before sync', () => {
	test('lists the files first, and claims only after the person says so', async () => {
		const run = deps(true)
		expect(await offerClaim(run.d)).toBe('claimed')
		expect(run.asked).toEqual([[{ path: 'A.md', lines: 2 }]])
		expect(run.written).toEqual(['A.md'])
		expect(readLines(run.files['A.md']).map((l) => l.by)).toEqual(['p-ada', 'p-ada'])
		expect(readLines(run.files['B.md']).map((l) => l.by)).toEqual(['local'])
		expect(run.told).toHaveLength(1)
		// Answered: never asked again.
		expect(await offerClaim(run.d)).toBe('not-yet')
		expect(run.asked).toHaveLength(1)
	})

	test('declining writes nothing and isn’t asked again', async () => {
		const run = deps(false)
		expect(await offerClaim(run.d)).toBe('declined')
		expect(run.written).toEqual([])
		expect(run.remembered).toEqual(['p-ada'])
	})

	test('a dismissed notice writes nothing and remembers nothing (asked again another time)', async () => {
		const run = deps(null)
		expect(await offerClaim(run.d)).toBe('dismissed')
		expect([run.written, run.remembered]).toEqual([[], []])
	})

	test('nothing is offered before the device has a person id, or before the index has read the vault', async () => {
		expect(await offerClaim(deps(true, { identity: () => null }).d)).toBe('not-yet')
		const early = deps(true, { paths: () => null })
		expect(await offerClaim(early.d)).toBe('not-yet')
		expect(early.asked).toEqual([])
	})

	test('no local comments under the person’s name: nothing asked', async () => {
		const run = deps(true, { identity: () => ({ personId: 'p-cy', name: 'Cy' }) })
		expect(await offerClaim(run.d)).toBe('nothing')
		expect(run.asked).toEqual([])
	})

	test('a file sync keeps on demand here is left out, said so, and offered again (the others are claimed)', async () => {
		const run = deps(true)
		run.files['D.md'] = run.files['A.md']
		const write = run.d.write
		run.d.write = (path, edits) => (path === 'D.md' ? Promise.reject(new NotOnDevice(path)) : write(path, edits))
		expect(await offerClaim(run.d)).toBe('claimed')
		expect(run.written).toEqual(['A.md'])
		expect(readLines(run.files['D.md']).map((l) => l.by)).toEqual(['local', 'local'])
		expect(run.told[0]).toContain("D.md isn't downloaded")
		// Not remembered: offered again, with only the file left.
		expect(run.remembered).toEqual([])
		expect(await offerClaim(run.d)).toBe('claimed')
		expect(run.asked[1]).toEqual([{ path: 'D.md', lines: 2 }])
	})

	test('any other failure to write stops the claim and is reported by the caller', async () => {
		const run = deps(true, { write: () => Promise.reject(new Error('disk full')) })
		await expect(offerClaim(run.d)).rejects.toThrow('disk full')
		expect(run.remembered).toEqual([])
	})
})
