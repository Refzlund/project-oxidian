import type { VaultRequest } from './agents';
import { fail } from './answer';

/**
 * @description The vault as an MCP server (streamable HTTP, without sessions of its own): `POST mcp` takes one JSON-RPC
 *   message and answers it as JSON; `GET` and `DELETE` are 405, as the specification allows a server that never speaks
 *   first. Its tools are `AGENT_TOOLS`, run by `runAgentTool` with the workspace key from the `authorization` header.
 *   → TODO(owner, tools): the body. Until then it answers as a server without MCP does.
 */
export async function mcp(r: VaultRequest): Promise<Response> {
	void r;
	return fail('not-found');
}
