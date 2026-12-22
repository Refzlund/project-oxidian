import { PROTOCOL_VERSION, statusFor, type ErrorCode } from '@oxidian/protocol';

/** A JSON answer, with the protocol the server speaks. */
export const json = (value: unknown, status = 200) =>
	new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'x-oxidian-protocol': String(PROTOCOL_VERSION) } });

/** A refusal: `{ error }`, with the code's own status. */
export const fail = (code: ErrorCode) => json({ error: code }, statusFor(code));

/** For answers that hold what only their caller may see, or that change by the minute: nothing between keeps them. */
export const NO_STORE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
