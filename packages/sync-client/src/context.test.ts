import { expect, test } from 'bun:test'
import { deviceFilesOf } from '@oxidian/paths'
import { willSync, type PathScope } from './context'

/** A vault with a code project (a folder holding `.git`) and the person's own per-device folder. */
const scope: PathScope = {
	configDir: '.obsidian',
	exclusions: ['Archive'],
	gitRepos: ['Code/tool'],
	deviceFiles: deviceFilesOf('.obsidian', ['Private'])
}

test('sync sends an ordinary note, and leaves out git repositories, per-device files and exclusions', () => {
	expect(willSync(scope, 'Notes/plan.md')).toBe(true)
	expect(willSync(scope, 'Code/tool/README.md')).toBe(false)
	expect(willSync(scope, 'Private/diary.md')).toBe(false)
	expect(willSync(scope, 'Archive/old.md')).toBe(false)
	expect(willSync(scope, '.oxidian/state.md')).toBe(false)
})
