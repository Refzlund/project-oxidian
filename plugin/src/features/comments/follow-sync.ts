import type { Person } from '@oxidian/protocol'

/*
	How comments follow sync as it comes up. Comments mount when the workspace is ready, before sync's engine
	has started: what they learn from sync in that window must say "not yet", never "nobody".
*/

/** The part of `SyncController` the people list is read from. */
export interface PeopleSource {
	/** The running engine, or null before sync has started (and without sync). */
	engine: { api: { people(): Promise<{ people: Person[] }> } } | null
}

/**
 * @description The vault's people for comments (`CommentsPorts.people`): null while there is no engine to ask.
 *   → GOTCHA: never `[]` for "no engine yet": the context keeps an answered list as fresh for minutes and saves
 *   it on the device, so an empty answer before sync starts hides everyone from the `@` list and names.
 * @param sync - the plugin's sync controller; absent when sync isn't registered
 * @returns the people the server lists (removed ones included), or null without an engine
 * @throws what the server call throws (it can't be reached)
 */
export async function peopleOf(sync: PeopleSource | null | undefined): Promise<Person[] | null> {
	const engine = sync?.engine
	return engine ? (await engine.api.people()).people : null
}

/** What `followSync` subscribes to: the plugin's settings and sync, and its own teardown. */
export interface FollowedPlugin {
	settings: { onChange(fn: () => void): () => void }
	sync?: { onChange(fn: () => void): () => void } | null
	/** Runs a teardown when the plugin unloads. */
	register(fn: () => void): void
}

/**
 * @description Calls `changed` on every sync change (it started, connected, joined or left a vault) and every
 *   settings change (the name or colour), until the plugin unloads: who the user is, their colour and the
 *   people list are read anew (`CommentsContext.syncChanged`).
 */
export function followSync(plugin: FollowedPlugin, changed: () => void): void {
	plugin.register(plugin.settings.onChange(changed))
	const offSync = plugin.sync?.onChange(changed)
	if (offSync) plugin.register(offSync)
}
