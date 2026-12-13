/**
 * The person cancelled a tool part way, before it wrote anything (`kept-on-demand.ts`'s *Cancel*). Not a
 * failure: the dialog shows the message and stays open, and nothing is logged (`session.svelte.ts` `ToolRun`).
 */
export class ToolCancelled extends Error {
	constructor(message = 'Nothing was changed.') {
		super(message)
		this.name = 'ToolCancelled'
	}
}
