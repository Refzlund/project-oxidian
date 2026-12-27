import { describe, expect, test } from 'bun:test'
import { SyncError, type Agent } from '@oxidian/protocol'
import { shutOut } from './shut-out'

const PHONE = { deviceId: 'd1', name: 'Old phone' }
const agent = (id: string, more: Partial<Agent> = {}) => ({ agentId: id, name: `Agent ${id}`, madeOn: 'd1', ended: null, expires: 100, ...more }) as Agent

/** Runs it over a stand-in server: what was called, asked and said (`!` for what stays on screen). */
async function run(more: { agents?: Agent[]; list?: () => never; revoke?: () => never; yes?: boolean; cantEnd?: string }) {
	const did: string[] = []
	const said: string[] = []
	const asked: string[][] = []
	const error = await shutOut(PHONE, {
		revoke: async (id) => (more.revoke?.(), did.push(`revoke ${id}`)),
		agents: {
			list: async () => more.list?.() ?? more.agents ?? [],
			end: async (id) => {
				if (id === more.cantEnd) throw new SyncError('network')
				did.push(`end ${id}`)
				return { ok: true }
			}
		},
		confirm: async (...question) => (asked.push(question), more.yes ?? true),
		notice: (text, stay) => void said.push((stay ? '! ' : '') + text),
		now: () => 50
	}).then(
		() => null,
		(e: unknown) => e
	)
	return { did, said, asked, error }
}
const fails = (code: 'network' | 'not-found') => () => {
	throw new SyncError(code)
}

describe('shutting a device out', () => {
	test("only the agents added on it that still work are offered, and ended once the person says so", async () => {
		const agents = [agent('a'), agent('b', { madeOn: 'd2' }), agent('c', { ended: 1 }), agent('d', { expires: 50 }), agent('e', { madeOn: undefined })]
		const yes = await run({ agents })
		expect(yes.asked).toEqual([['End it too?', 'AI access was given on "Old phone": "Agent a". Whoever has that device may have its key, which still works.', 'End it']])
		expect(yes.did).toEqual(['revoke d1', 'end a'])
		expect(yes.said).toEqual(['"Old phone" is shut out.', 'Ended "Agent a".'])
		expect((await run({ agents, yes: false })).did).toEqual(['revoke d1'])
	})

	test('it could not be shut out: that is an error, and nothing else is done', async () => {
		const r = await run({ agents: [agent('a')], revoke: fails('network') })
		expect(r.error).toBeInstanceOf(SyncError)
		expect([r.did, r.said, r.asked]).toEqual([[], [], []])
	})

	test("shut out, but the agents couldn't be listed: both are said, and it is no error (mutant: letting it throw)", async () => {
		const r = await run({ list: fails('network') })
		expect(r.error).toBeNull()
		expect(r.said[0]).toBe('"Old phone" is shut out.')
		expect(r.said[1]).toStartWith('! Couldn\'t check whether AI access was given on "Old phone".')
		expect(r.said[1]).toContain('its key still works')
	})

	test('a server from before agents: nothing to say about them', async () => {
		expect((await run({ list: fails('not-found') })).said).toEqual(['"Old phone" is shut out.'])
	})

	test("one that couldn't be ended is named, and the others are ended all the same", async () => {
		const r = await run({ agents: [agent('a'), agent('b'), agent('c')], cantEnd: 'a' })
		expect(r.error).toBeNull()
		expect(r.did).toEqual(['revoke d1', 'end b', 'end c'])
		expect(r.said.slice(1)).toEqual(['Ended "Agent b" and "Agent c".', '! Couldn\'t end "Agent a": its key still works. Try again under Settings → Oxidian → Sync → AI access.'])
	})
})
