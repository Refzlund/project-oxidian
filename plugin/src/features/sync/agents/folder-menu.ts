/*
	──────────────────────────────
	  AI access in a folder's menu
	──────────────────────────────
	Which items a folder's menu gets, from what the server last said: its lanes, who has taken it, and exact files. Pure;
	`register.ts` adds them in Obsidian's menu and Notebook Navigator's, and does what they say.
*/

import { within } from '@oxidian/sync-client'
import type { Claim, FoldersState, Lane } from '@oxidian/protocol'
import { claimInfo, claimTitle, count } from './wording'

/** One menu item, and what choosing it does (null: it only tells something). */
export interface FolderItem {
	title: string
	icon: string
	checked?: boolean
	does: { do: 'lanes'; laneId: string } | { do: 'free'; claim: Claim } | { do: 'exact'; on: boolean } | null
}

const covers = (folder: string, path: string) => within(path, folder)
/** One of the two is the other, or inside it. */
const overlap = (a: string, b: string) => covers(a, b) || covers(b, a)

/**
 * @description The items for one folder.
 * @param freeable - ids of the accesses whose folders this person may free: their own, and everyone's for an admin
 */
export function folderItems(path: string, state: FoldersState, lanes: readonly Lane[], freeable: ReadonlySet<string>): FolderItem[] {
	const items: FolderItem[] = []
	const waiting = lanes.filter((l) => l.state === 'open' && l.files > 0 && overlap(path, l.base))
	if (waiting.length) items.push({ title: `Look at ${count(waiting.length, 'lane')} for this folder…`, icon: 'git-merge', does: { do: 'lanes', laneId: waiting[0].laneId } })

	// Taken above or below it too: two agents can't have folders inside each other.
	for (const claim of state.claims) {
		if (!overlap(claim.folder, path)) continue
		items.push(freeable.has(claim.agentId) ? { title: claimTitle(claim), icon: 'unlock', does: { do: 'free', claim } } : { title: claimInfo(claim), icon: 'bot', does: null })
	}

	const own = state.exact.some((f) => f.toLowerCase() === path.toLowerCase())
	const from = own ? undefined : state.exact.find((f) => covers(f, path))
	if (from !== undefined) items.push({ title: `Exact files, from folder ${from}`, icon: 'equal', checked: true, does: null })
	else items.push({ title: 'Exact files', icon: 'equal', checked: own, does: { do: 'exact', on: !own } })
	return items
}
