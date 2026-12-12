import { describe, expect, test } from 'bun:test'
import type { JoinInfo } from '@oxidian/protocol'
import { afterCheck, askJoinMessage, checkJoinCode, planJoinFile, readJoinFile, unusableJoinMessage, type InfoFetch } from './join-file'

const file = { server: 'https://sync.example.com', vault: 'family', code: 'AbCd1234_x', vaultName: 'Family' }
const info = (kind: JoinInfo['kind']): JoinInfo => ({ kind, by: 'Arthur', vaultName: 'Family', expires: 0, ...(kind === 'device' ? { personName: 'Basia' } : {}) })

describe('reading the join file', () => {
	test('reads what the join page writes', () => {
		expect(readJoinFile(JSON.stringify(file))).toEqual(file)
		const { vaultName: _, ...noName } = file
		expect(readJoinFile(JSON.stringify(noName))).toEqual(noName)
		// The server is reduced to its origin, as a join page address is.
		expect(readJoinFile(JSON.stringify({ ...file, server: 'https://sync.example.com/' }))?.server).toBe('https://sync.example.com')
	})

	test('refuses a damaged or unsafe file, so it never reaches a server', () => {
		for (const text of [
			'',
			'not json',
			'null',
			'[]',
			JSON.stringify({ ...file, server: 'javascript:alert(1)' }),
			JSON.stringify({ ...file, server: 'https://x.dev/elsewhere' }),
			JSON.stringify({ ...file, vault: '../x' }),
			JSON.stringify({ ...file, code: 'short' }),
			JSON.stringify({ ...file, code: 12345678 })
		])
			expect(readJoinFile(text)).toBeNull()
	})
})

describe('what a join file found at startup leads to', () => {
	test('a device that has joined no vault yet checks the code', () => {
		expect(planJoinFile(null, file)).toBe('check')
		expect(planJoinFile(null, null)).toBe('invalid')
	})

	test('it never runs again once this device has joined: only its own leftover file is deleted', () => {
		expect(planJoinFile({ server: file.server, vault: file.vault }, file)).toBe('remove')
		expect(planJoinFile({ server: `${file.server}/`, vault: file.vault }, file)).toBe('remove')
		// Someone else's vault, or an unreadable file, is left alone.
		expect(planJoinFile({ server: file.server, vault: 'work' }, file)).toBe('none')
		expect(planJoinFile({ server: 'https://other.example.com', vault: file.vault }, file)).toBe('none')
		expect(planJoinFile({ server: file.server, vault: file.vault }, null)).toBe('none')
	})

	test("a device code joins by itself; a new person is asked their name; a used one is reported, naming who made it when known", () => {
		expect(afterCheck({ state: 'usable', info: info('device') }, false)).toEqual({ do: 'join', by: 'Arthur' })
		expect(afterCheck({ state: 'usable', info: info('person') }, false)).toEqual({ do: 'ask', why: 'name' })
		expect(afterCheck({ state: 'unusable' }, false)).toEqual({ do: 'unusable' })
		expect(unusableJoinMessage('Arthur')).toContain('Ask Arthur for a new one')
		expect(unusableJoinMessage()).toContain('Ask whoever invited you for a new one')
	})

	test('it never joins by itself while YAOS is on, nor when the server could not be asked', () => {
		expect(afterCheck({ state: 'usable', info: info('device') }, true)).toEqual({ do: 'ask', why: 'yaos' })
		expect(afterCheck({ state: 'unknown', reason: 'offline' }, false)).toEqual({ do: 'ask', why: 'unknown' })
		expect(askJoinMessage('name', 'Family')).toContain('type your name')
		expect(askJoinMessage('yaos')).toContain('YAOS')
		expect(askJoinMessage('unknown')).toContain('tries again when Obsidian next starts')
	})
})

describe('asking the server about the code', () => {
	const answer =
		(status: number, body?: unknown): InfoFetch =>
		async () =>
			new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

	test('asks the join page info address, which never uses the code up', async () => {
		const asked: string[] = []
		await checkJoinCode(async (url) => {
			asked.push(url)
			return new Response(JSON.stringify(info('device')))
		}, file)
		expect(asked).toEqual(['https://sync.example.com/join/family/AbCd1234_x/info'])
	})

	test('usable, unusable (409), and unknown for anything else', async () => {
		expect(await checkJoinCode(answer(200, info('person')), file)).toEqual({ state: 'usable', info: info('person') })
		expect(await checkJoinCode(answer(409, { error: 'invite-used' }), file)).toEqual({ state: 'unusable' })
		expect((await checkJoinCode(answer(404), file)).state).toBe('unknown')
		expect((await checkJoinCode(answer(200, { kind: 'widget' }), file)).state).toBe('unknown')
		expect((await checkJoinCode(async () => new Response('<html>', { status: 200 }), file)).state).toBe('unknown')
		const offline = await checkJoinCode(async () => Promise.reject(new TypeError('Failed to fetch')), file)
		expect(offline).toEqual({ state: 'unknown', reason: 'Failed to fetch' })
	})
})
