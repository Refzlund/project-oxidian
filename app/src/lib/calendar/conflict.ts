/*
	Resolving a refused save (`changed`: a property was changed on another device since the
	editor opened). "Use mine" writes over it; "Keep theirs" leaves the contested properties alone
	and writes the rest.

	→ KEY: Start, End and Repeat move TOGETHER (an "All of them" move writes all three). Keeping
	  only their End next to my Start could leave an event ending before it starts, so if any of
	  them is contested, the whole group is theirs.
*/

import { PROP } from '@oxidian/calendar'
import type { Command } from '../native/contract'

type SetProperties = Extract<Command, { t: 'set-properties' }>

/** Properties that are only ever kept or written together. */
const GROUPS: readonly string[][] = [[PROP.start, PROP.end, PROP.repeat]]

/** The contested names, widened to every member of a group one of them is in (lower-cased). */
export function contestedKeys(contested: readonly string[]): Set<string> {
	const out = new Set(contested.map((k) => k.toLowerCase()))
	for (const group of GROUPS) if (group.some((k) => out.has(k.toLowerCase()))) for (const k of group) out.add(k.toLowerCase())
	return out
}

/** The command again, overwriting whatever changed elsewhere. */
export function useMine(cmd: SetProperties): SetProperties {
	const { expect: _expect, ...rest } = cmd
	return rest
}

/**
 * @description The command without the contested properties (and their groups), still guarding
 * the rest; null when nothing is left to send.
 */
export function keepTheirs(cmd: SetProperties, contested: readonly string[]): SetProperties | null {
	const drop = contestedKeys(contested)
	const keep = ([k]: [string, unknown]) => !drop.has(k.toLowerCase())
	const out: SetProperties = { t: 'set-properties', fileId: cmd.fileId }
	const set = Object.fromEntries(Object.entries(cmd.set ?? {}).filter(keep))
	const remove = (cmd.remove ?? []).filter((k) => !drop.has(k.toLowerCase()))
	const expect = Object.fromEntries(Object.entries(cmd.expect ?? {}).filter(keep))
	if (Object.keys(set).length) out.set = set
	if (remove.length) out.remove = remove
	if (cmd.add && Object.keys(cmd.add).length) out.add = cmd.add
	if (cmd.drop && Object.keys(cmd.drop).length) out.drop = cmd.drop
	if (Object.keys(expect).length && out.set) out.expect = expect
	return out.set || out.remove || out.add || out.drop ? out : null
}
