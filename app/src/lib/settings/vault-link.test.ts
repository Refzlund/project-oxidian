import { expect, test } from 'bun:test'
import { vaultLinkLine } from './vault-link'

const link = { folder: 'Family', location: 'Documents/Family' }

test('says where the folder is and whether notes are read from it', () => {
	expect(vaultLinkLine({ ...link, state: 'linked' })).toEqual({ text: 'Documents/Family · notes are read from here, not kept twice', tone: 'muted' })
})

test('every state that leaves notes to the server is a warning that says so', () => {
	for (const state of ['waiting', 'other', 'lost'] as const) {
		const line = vaultLinkLine({ ...link, state })
		expect(line.tone).toBe('warning')
		expect(line.text).toContain('notes come from the server')
		expect(line.text.startsWith('Documents/Family · ')).toBe(true)
	}
})
