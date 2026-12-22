import { SyncError, type AgentTool, type AgentToolAnswers, type AgentToolArgs, type Principal } from '@oxidian/protocol';
import type { AgentToolReply } from '../core/agent-files';
import type { VaultRequest } from './agents';

/**
 * @description Runs one agent tool: the vault does what it can (core/agent-files.ts), and for text files that aren't notes
 *   this reads their chunks from storage, or stores the new content and commits it, then answers.
 *   → TODO(owner, tools): `needs` and `store`.
 * @param r - the request, for the platform's storage and the vault
 * @param p - the caller, already signed in (`toolCaller`)
 * @param args - checked against `AGENT_TOOLS[tool]`
 * @throws SyncError with the vault's refusal; too-large for a file past `LIMITS.agentWriteChars`
 */
export async function runAgentTool<T extends AgentTool>(r: VaultRequest, p: Principal, tool: T, args: AgentToolArgs<T>): Promise<AgentToolAnswers[T]> {
	const reply = (await r.call('agentTool', p, tool, args)) as AgentToolReply<T>;
	if ('done' in reply) return reply.done;
	throw new SyncError('not-found');
}
