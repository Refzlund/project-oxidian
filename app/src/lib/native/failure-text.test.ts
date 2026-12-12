import { expect, test } from 'bun:test'
import { failureText } from './index'

test('a failed call shows only the native side’s sentence', () => {
	// As Tauri's Android bridge rejects (measured on the emulator), with the method `call` adds in front.
	expect(failureText(new Error('joinInfo: [bad-payload] - That isn’t a join link.'))).toBe('That isn’t a join link.')
	expect(failureText(new Error('installVault: [invite-used] - The code for the vault no longer works: ask again.'))).toBe(
		'The code for the vault no longer works: ask again.'
	)
	// The mock (and a desktop bridge) rejects without a code.
	expect(failureText(new Error('join: Type your name.'))).toBe('Type your name.')
	expect(failureText('openVault: Obsidian isn’t installed on this phone.')).toBe('Obsidian isn’t installed on this phone.')
	// A sentence with a colon of its own keeps it.
	expect(failureText(new Error('This link no longer works: it was used.'))).toBe('This link no longer works: it was used.')
})
