import { LIMITS } from '@oxidian/protocol';

/** Largest tool call read, in bytes: `edit` with two texts of `LIMITS.agentWriteChars`, each character taking three. */
export const MESSAGE_MAX = 6 * LIMITS.agentWriteChars + 64 * 1024;

/**
 * @description A request's body as text, for the routes an agent sends whole texts to.
 *   → KEY: counted while it's read, and no more is read past `max`: `content-length` is only what the sender says, and may be
 *     absent or wrong. A body that says it's too large isn't read at all.
 * @param max - bytes
 * @returns null when it's larger
 */
export async function bodyText(request: Request, max: number = MESSAGE_MAX): Promise<string | null> {
	if (Number(request.headers.get('content-length') ?? 0) > max) return null;
	if (!request.body) return '';
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let text = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > max) {
			await reader.cancel();
			return null;
		}
		text += decoder.decode(value, { stream: true });
	}
}
