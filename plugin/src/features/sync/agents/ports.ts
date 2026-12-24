import type { AgentApi } from '@oxidian/sync-client'
import type { Agent, PersonId } from '@oxidian/protocol'

/** What the AI access screens need from Obsidian, the server and the rest of the feature, so they run in tests without any. */
export interface AgentPorts {
	/** The reader's person id: other people's accesses (an admin sees them) offer only End. */
	me: PersonId
	/** This vault's server and name, for the instruction. */
	server: string
	vault: string
	/** The calls to the server. The list itself goes through `list`, so the marks follow it. */
	api: Pick<AgentApi, 'create' | 'edit' | 'newKey' | 'end' | 'opened' | 'changes' | 'use' | 'log' | 'seen' | 'allowDeletes' | 'laneDiff' | 'laneTexts' | 'laneMerge' | 'laneDiscard' | 'lanes'>
	/** Fetches the accesses afresh. @throws not-found from a server without agents */
	list(): Promise<Agent[]>
	/** Whether the server gives an access files its person marked Private, as it said with the last `list`. */
	privateToo(): boolean
	/** Names of the vault's people, for whose access another person's is. */
	people(): Promise<ReadonlyMap<PersonId, string>>
	/** Every folder in the vault, by path. */
	vaultFolders(): string[]
	/** Asks before something that can't simply be undone; resolves true to go ahead. */
	confirm(title: string, text: string, action: string): Promise<boolean>
	/** Says something briefly. Never given the key. */
	notice(text: string): void
	/** Puts a text on the clipboard; false when it was refused. */
	copy(text: string): Promise<boolean>
	/** Opens a file in the workspace; false (having said so) when it isn't on this device. */
	open(path: string): boolean
	/** Shows a file's earlier versions. */
	history(path: string): void
	/** Calls back when the server said that agents changed; returns how to stop. */
	onChanged(fn: () => void): () => void
	/** The reader's clock. */
	now(): number
}
