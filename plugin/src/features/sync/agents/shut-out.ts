/*
	──────────────────────────────
	   Shutting a device out
	──────────────────────────────
	Settings → Sync → People → Shut out, with what comes after it: the AI agents added on that device keep their keys, so
	whoever has the device may have them too, and the person is asked whether to end them.

	→ KEY: once the device is shut out, nothing here throws. An error would read as if the device were still in, and the
	  agents whose keys still work would never be mentioned: what couldn't be done is said, with where to do it.
*/

import type { AgentApi } from '@oxidian/sync-client'
import { isOldServer, listed } from './wording'

/** What shutting a device out needs. */
export interface ShutOutPorts {
	revoke(deviceId: string): Promise<unknown>
	agents: Pick<AgentApi, 'list' | 'end'>
	confirm(text: string): boolean
	/** `stay`: until it's closed, for something left to do. */
	notice(text: string, stay?: boolean): void
	now(): number
}

const quoted = (names: readonly string[]) => listed(names.map((n) => `"${n}"`), 10)

/**
 * @description Shuts a device out, then offers to end the agents added on it.
 * @throws what shutting it out throws: nothing was changed then
 */
export async function shutOut(device: { deviceId: string; name: string }, ports: ShutOutPorts): Promise<void> {
	await ports.revoke(device.deviceId)
	ports.notice(`"${device.name}" is shut out.`)

	let made: { agentId: string; name: string }[]
	try {
		made = (await ports.agents.list()).filter((a) => a.madeOn === device.deviceId && a.ended === null && a.expires > ports.now())
	} catch (e) {
		// RECOVER: a server from before agents has none. REPORT anything else: the person looks for themselves.
		if (!isOldServer(e)) ports.notice(`Couldn't check whether AI agents were added on "${device.name}". If any were, their keys still work: end them under Settings → Oxidian → Sync → Agents.`, true)
		return
	}
	if (!made.length) return

	const names = quoted(made.map((a) => a.name))
	const [who, keys, them] = made.length === 1 ? ['An AI agent was', 'its key, which still works', 'it'] : [`${made.length} AI agents were`, 'their keys, which still work', 'them']
	if (!ports.confirm(`${who} added on "${device.name}": ${names}. Whoever has that device may have ${keys}.\n\nEnd ${them} too?`)) return

	const ended: string[] = []
	const left: string[] = []
	for (const agent of made) {
		// REPORT: said below, by name; one that couldn't be ended doesn't keep the others going.
		await ports.agents.end(agent.agentId).then(
			() => ended.push(agent.name),
			() => left.push(agent.name)
		)
	}
	if (ended.length) ports.notice(`Ended ${quoted(ended)}.`)
	if (left.length) ports.notice(`Couldn't end ${quoted(left)}: ${left.length === 1 ? 'its key still works' : 'their keys still work'}. Try again under Settings → Oxidian → Sync → Agents.`, true)
}
