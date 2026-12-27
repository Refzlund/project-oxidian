/*
	──────────────────────────────
	   Shutting a device out
	──────────────────────────────
	Settings → Sync → People → Shut out, with what comes after it: the AI accesses made on that device keep their keys, so
	whoever has the device may have them too, and the person is asked whether to end them.

	→ KEY: once the device is shut out, nothing here throws. An error would read as if the device were still in, and the
	  accesses whose keys still work would never be mentioned: what couldn't be done is said, with where to do it.
*/

import type { AgentApi } from '@oxidian/sync-client'
import { cut, isOldServer, listed } from './wording'

/** What shutting a device out needs. */
export interface ShutOutPorts {
	revoke(deviceId: string): Promise<unknown>
	agents: Pick<AgentApi, 'list' | 'end'>
	/** Asks; `action` is what the button that goes ahead says. */
	confirm(title: string, text: string, action: string): Promise<boolean>
	/** `stay`: until it's closed, for something left to do. */
	notice(text: string, stay?: boolean): void
	now(): number
}

const quoted = (names: readonly string[]) => listed(names.map((n) => `"${cut(n)}"`), 10)

/**
 * @description Shuts a device out, then offers to end the accesses made on it.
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
		if (!isOldServer(e)) ports.notice(`Couldn't check whether AI access was given on "${device.name}". If any was, its key still works: end it under Settings → Oxidian → Sync → AI access.`, true)
		return
	}
	if (!made.length) return

	const names = quoted(made.map((a) => a.name))
	const [keys, them] = made.length === 1 ? ['its key, which still works', 'it'] : ['their keys, which still work', 'them']
	if (!(await ports.confirm(`End ${them} too?`, `AI access was given on "${device.name}": ${names}. Whoever has that device may have ${keys}.`, `End ${them}`))) return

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
	if (left.length) ports.notice(`Couldn't end ${quoted(left)}: ${left.length === 1 ? 'its key still works' : 'their keys still work'}. Try again under Settings → Oxidian → Sync → AI access.`, true)
}
