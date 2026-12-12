import { expect, test } from 'bun:test'
import { isJoinLink } from './join-link'

test('join links go to the join screen, pairing links to pairing', () => {
	expect(isJoinLink('oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH&n=Family')).toBe(true)
	expect(isJoinLink('  https://sync.example.com/join/home/AbCd1234efGH  ')).toBe(true)
	expect(isJoinLink('http://127.0.0.1:8787/join/v1/AbCd1234efGH/vault.zip')).toBe(true)

	expect(isJoinLink('oxidian://pair?s=https%3A%2F%2Fsync.example.com&v=home&c=AbC')).toBe(false)
	// A pairing link carried by an https address (its fields in the query) stays a pairing link.
	expect(isJoinLink('https://oxidian.example/pair?v=v1&c=code&s=http://192.168.1.5:8787')).toBe(false)
	expect(isJoinLink('https://sync.example.com/join/home')).toBe(false)
	expect(isJoinLink('ftp://sync.example.com/join/home/AbCd1234efGH')).toBe(false)
	expect(isJoinLink('not a link')).toBe(false)
	expect(isJoinLink('')).toBe(false)
})
