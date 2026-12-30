import { describe, expect, test } from 'bun:test'
import type { TFile } from 'obsidian'
import type { ConfirmChoice } from '../../shared/confirm-choice'
import { workHeld } from '../../shared/held-work'
import { saveVariablesAgain, type SaveAgainHost } from './save-again'

/** A vault of notes by path, each with its frontmatter. */
type Vault = Record<string, Record<string, unknown> | undefined>

const vault: Vault = {
	'Plain.md': { variables: { $x: 1 } },
	'Old.md': { Variables: { $d: '5 km' } },
	'Budget.md': { 'oxidian-sheet': true, variables: { $total: 5 } },
	'Text.md': { title: 'no variables' },
	'Odd.md': { variables: 'see appendix' },
	'Bare.md': undefined
}

/**
 * Runs **Save variables again** over `vault` with stand-ins.
 * @param answer - what the person answers the confirmation
 */
async function run(options: { sheetsActive: boolean; answer: boolean; failing?: string }) {
	const asked: ConfirmChoice[] = []
	const saved: string[] = []
	const files = Object.keys(vault).map((path) => ({ path, extension: 'md' }) as TFile)
	const host: SaveAgainHost = {
		app: {
			vault: { getMarkdownFiles: () => files },
			metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: vault[file.path] }) }
		} as never,
		saveNow: async (file, saveOptions) => {
			if (file.path === options.failing) throw new Error('gone')
			// Every save of the command replaces what an older version saved (`SaveOptions`); a plain save would keep it.
			if (!workHeld().includes('variables being saved again')) throw new Error('nobody was told that it runs')
			if (!saveOptions.upgradeOlderSaves) throw new Error(`${file.path} was saved without upgrading older saves`)
			saved.push(file.path)
		},
		sheetsActive: () => options.sheetsActive,
		confirm: async (_app, choice) => {
			asked.push(choice)
			return options.answer
		}
	}
	const outcome = await saveVariablesAgain(host)
	expect(workHeld()).toEqual([])
	return { asked, saved, outcome }
}

describe('Save variables again', () => {
	test('asks with the number of notes, then saves every note with a `variables` map', async () => {
		const { asked, saved, outcome } = await run({ sheetsActive: true, answer: true })
		expect(asked).toHaveLength(1)
		expect(asked[0].message).toContain('3 notes')
		expect(saved).toEqual(['Plain.md', 'Old.md', 'Budget.md'])
		expect(outcome).toEqual({ found: 3, saved: 3, failed: 0, skippedSheets: 0 })
	})

	test('saves nothing when the person says no', async () => {
		const { saved, outcome } = await run({ sheetsActive: true, answer: false })
		expect(saved).toEqual([])
		expect(outcome.saved).toBe(0)
	})

	test('with Spreadsheets off, leaves spreadsheet notes alone (their named cells would be removed) and says so', async () => {
		const { asked, saved, outcome } = await run({ sheetsActive: false, answer: true })
		expect(asked[0].message).toContain('2 notes')
		expect(asked[0].message).toContain('1 spreadsheet note is left as it is while Spreadsheets is off')
		expect(saved).toEqual(['Plain.md', 'Old.md'])
		expect(outcome).toEqual({ found: 2, saved: 2, failed: 0, skippedSheets: 1 })
	})

	test('a note that fails is counted and the rest are still saved', async () => {
		const { saved, outcome } = await run({ sheetsActive: true, answer: true, failing: 'Plain.md' })
		expect(saved).toEqual(['Old.md', 'Budget.md'])
		expect(outcome).toEqual({ found: 3, saved: 2, failed: 1, skippedSheets: 0 })
	})
})
