import { expect, test } from 'bun:test'
import { inviteLink, parseInvite, parsePhonePairLink, parseSetupLink, phonePairLink } from './invite'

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

test('phone pairing links round trip, with the vault name for opening notes', () => {
	const link = phonePairLink('https://sync.example.com/', 'family', 'abc_123', 'My Vault')
	expect(link.startsWith('oxidian://pair?')).toBe(true)
	expect(parsePhonePairLink(link)).toEqual({ server: 'https://sync.example.com', vault: 'family', code: 'abc_123', vaultName: 'My Vault' })
	expect(parsePhonePairLink('obsidian://oxidian-invite?server=x')).toBeNull()
	expect(parsePhonePairLink('oxidian://pair?s=ftp://x&v=a&c=b')).toBeNull()
})
