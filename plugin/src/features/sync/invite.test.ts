import { expect, test } from 'bun:test'
import { joinUrl, LIMITS, SyncError } from '@oxidian/protocol'
import { expiresIn, hasJoinPage, inviteLink, JOIN_PAGE_SINCE, linkLifetime, parseInvite, parsePhonePairLink, parseSetupLink, phoneInvite, phonePairLink, shareLink } from './invite'

test('setup links from a fresh server', () => {
	expect(parseSetupLink('obsidian://oxidian-setup?server=https%3A%2F%2Foxidian-sync.me.workers.dev&code=abcdefgh123')).toEqual({
		server: 'https://oxidian-sync.me.workers.dev',
		code: 'abcdefgh123'
	})
	expect(parseSetupLink({ server: 'https://x.dev/', code: 'abcdefgh123' })).toEqual({ server: 'https://x.dev', code: 'abcdefgh123' })
	expect(parseSetupLink({ server: 'javascript:alert(1)', code: 'abcdefgh123' })).toBeNull()
	expect(parseSetupLink('obsidian://oxidian-setup?server=https://x.dev')).toBeNull()
})

test('invite links round trip', () => {
	const link = inviteLink('https://sync.example.com/', 'family', 'abc_123')
	expect(parseInvite(link)).toEqual({ server: 'https://sync.example.com', vault: 'family', code: 'abc_123' })
})

test('other links are refused', () => {
	expect(parseInvite('https://example.com')).toBeNull()
	expect(parseInvite('obsidian://oxidian-invite?server=javascript:alert(1)&vault=v&code=c')).toBeNull()
	expect(parseInvite('obsidian://oxidian-invite?server=https://x&vault=../x&code=c')).toBeNull()
})

test('a phone is paired with no folders, except on a server too old to pair one without them', async () => {
	const asked: (string[] | undefined)[] = []
	// A current server: one ask, no folders.
	const current = (folders?: string[]) => (asked.push(folders), Promise.resolve('code1'))
	expect(await phoneInvite(current)).toBe('code1')
	expect(asked).toEqual([undefined])
	// An older server refuses a phone without folders; asked again with Calendar, it pairs.
	asked.length = 0
	const older = (folders?: string[]) => (asked.push(folders), folders ? Promise.resolve('code2') : Promise.reject(new SyncError('bad-request')))
	expect(await phoneInvite(older)).toBe('code2')
	expect(asked).toEqual([undefined, ['Calendar']])
	// Any other refusal is not retried.
	asked.length = 0
	const offline = (folders?: string[]) => (asked.push(folders), Promise.reject(new SyncError('network')))
	expect(await phoneInvite(offline).catch((e: SyncError) => e.code)).toBe('network')
	expect(asked).toEqual([undefined])
})

test('phone pairing links round trip, with the vault name for opening notes', () => {
	const link = phonePairLink('https://sync.example.com/', 'family', 'abc_123', 'My Vault')
	expect(link.startsWith('oxidian://pair?')).toBe(true)
	expect(parsePhonePairLink(link)).toEqual({ server: 'https://sync.example.com', vault: 'family', code: 'abc_123', vaultName: 'My Vault' })
	expect(parsePhonePairLink('obsidian://oxidian-invite?server=x')).toBeNull()
	expect(parsePhonePairLink('oxidian://pair?s=ftp://x&v=a&c=b')).toBeNull()
})

test('a join page address reads as the same invite as its obsidian:// link', () => {
	const target = { server: 'https://sync.example.com', vault: 'family', code: 'AbCd1234_x' }
	expect(parseInvite(joinUrl(target))).toEqual(target)
	expect(parseInvite(`  ${joinUrl(target)}/vault.zip `)).toEqual(target)
	expect(parseInvite(inviteLink(target.server, target.vault, target.code))).toEqual(target)
	// Other https addresses are still refused.
	expect(parseInvite('https://sync.example.com/api/vaults/family/claim')).toBeNull()
	expect(parseInvite('https://sync.example.com/join/family/short')).toBeNull()
})

test('the link handed out follows the server: the join page from 0.1.28, the obsidian:// link before or when unknown', () => {
	const target = { server: 'https://sync.example.com', vault: 'family', code: 'AbCd1234_x' }
	expect(shareLink(target, '0.1.28')).toBe('https://sync.example.com/join/family/AbCd1234_x')
	expect(shareLink(target, '0.2.0')).toBe('https://sync.example.com/join/family/AbCd1234_x')
	expect(shareLink(target, '1.0.0')).toBe('https://sync.example.com/join/family/AbCd1234_x')
	expect(shareLink(target, '0.1.27')).toBe(inviteLink(target.server, target.vault, target.code))
	expect(shareLink(target, null)).toBe(inviteLink(target.server, target.vault, target.code))
	expect([hasJoinPage(JOIN_PAGE_SINCE), hasJoinPage('0.1.9'), hasJoinPage(null)]).toEqual([true, false, false])
})

test("a new person's link lasts a week, a device's a day, as the server keeps them", () => {
	expect(linkLifetime('person')).toBe('7 days')
	expect(linkLifetime('device')).toBe('a day')
	expect(LIMITS.personInviteMs).toBe(7 * 24 * 3600_000)
})

test('when an open link expires, rounded down', () => {
	const now = 1_000_000_000
	expect(expiresIn(now + 30_000, now)).toBe('expires in under a minute')
	expect(expiresIn(now + 60_000, now)).toBe('expires in a minute')
	expect(expiresIn(now + 59 * 60_000, now)).toBe('expires in 59 minutes')
	expect(expiresIn(now + 3600_000, now)).toBe('expires in an hour')
	expect(expiresIn(now + LIMITS.inviteMs - 1, now)).toBe('expires in 23 hours')
	expect(expiresIn(now + LIMITS.inviteMs, now)).toBe('expires in a day')
	expect(expiresIn(now + LIMITS.personInviteMs - 60_000, now)).toBe('expires in 6 days')
	expect(expiresIn(now - 5000, now)).toBe('expires in under a minute')
})
