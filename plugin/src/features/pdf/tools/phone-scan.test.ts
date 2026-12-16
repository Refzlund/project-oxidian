import { describe, expect, test } from 'bun:test'
import { scanPointer } from './phone-scan'

describe('where Obsidian scans itself, Scan to PDF points to its scanner', () => {
	test('naming Make searchable only while text recognition is available', () => {
		expect(scanPointer(true)).toContain('Make searchable')
		expect(scanPointer(false)).not.toContain('Make searchable')
		for (const available of [true, false]) {
			expect(scanPointer(available)).toContain('Insert attachment')
			expect(scanPointer(available)).toContain('Organise pages → Scanned page')
		}
	})
})
