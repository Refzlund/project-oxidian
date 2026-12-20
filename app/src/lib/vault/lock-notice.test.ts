import { expect, test } from 'bun:test'
import type { Pairing } from '../native/contract'
import { lockNoticeDue, lockNoticeFor } from './lock-notice'

const pairing: Pairing = { server: 'https://sync.example', vaultId: 'family', personName: 'Ada', deviceName: 'Phone' }

test('the screen-lock notice shows on a paired phone without a lock, until dismissed for that pairing', () => {
	expect(lockNoticeDue(pairing, false, null)).toBe(true)
	expect(lockNoticeDue(pairing, false, lockNoticeFor(pairing))).toBe(false)
	// Paired again with another vault: said again.
	expect(lockNoticeDue({ ...pairing, vaultId: 'work' }, false, lockNoticeFor(pairing))).toBe(true)
})

test('it never shows with a lock, before the lock is known, or unpaired', () => {
	expect(lockNoticeDue(pairing, true, null)).toBe(false)
	expect(lockNoticeDue(pairing, null, null)).toBe(false)
	expect(lockNoticeDue(null, false, null)).toBe(false)
})
