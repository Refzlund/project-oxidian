import { LIMITS } from '@oxidian/protocol';

/** Largest tool call read, in bytes: `edit` with two texts of `LIMITS.agentWriteChars`, each character taking three. */
export const MESSAGE_MAX = 6 * LIMITS.agentWriteChars + 64 * 1024;

/**
 * @description A request's body.
 *   → KEY: counted while it's read, and no more is read past `max`: `content-length` is only what the sender says, and may be
 *     absent or wrong. A body that says it's too large isn't read at all.
 * @param max - bytes
 * @returns null when it's larger
 */
export async function bodyBytes(request: Request, max: number): Promise<Uint8Array | null> {
	if (Number(request.headers.get('content-length') ?? 0) > max) return null;
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of (request.body ?? []) as AsyncIterable<Uint8Array>) {
		size += part.byteLength;
		if (size > max) return null;
		parts.push(part);
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.byteLength;
	}
	return bytes;
}

/** The same as text; without `max`, for the routes an agent sends whole texts to. */
export async function bodyText(request: Request, max: number = MESSAGE_MAX): Promise<string | null> {
	const bytes = await bodyBytes(request, max);
	return bytes && new TextDecoder().decode(bytes);
}
