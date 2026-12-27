/*
	──────────────────────────────
	   Awareness fields
	──────────────────────────────
	The cursor and presence states a device shares in a live note travel as y-protocols awareness updates, which
	the server passes on without storing. Most fields are anyone's to send (a name, a place, a text cursor, the
	pointer's motion). One is what someone has IN HAND: a preview of a change they're making (`draft`). A person who
	may only read the note makes no changes, so the server takes it out of whatever a read-only connection sends
	(`withoutFields`): a reader can never put a preview, a ghost shape or an embed's address, on anyone's screen.
	Their pointer still glides: `motion` alone moves nothing (a drag's offset in it is read only beside a draft).

	→ NOTE: the update format is y-protocols' own (`encodeAwarenessUpdate`): a count, then per client its id, its
	  clock and its state as JSON, numbers as lib0's variable-length unsigned integers. Read and written here
	  without lib0, which the server doesn't depend on.
*/

/** The awareness fields a client shares: where it is, what it has in hand, how its pointer moves. */
export const AWARENESS_FIELDS = { place: 'place', draft: 'draft', motion: 'motion' } as const;

/** What a read-only connection may not send: the server takes these out before passing its awareness on. */
export const IN_HAND_FIELDS: readonly string[] = [AWARENESS_FIELDS.draft];

/** Reads lib0's variable-length unsigned integers and strings from `bytes`. */
class Reader {
	at = 0;
	constructor(private readonly bytes: Uint8Array) {}

	uint(): number {
		let n = 0;
		let scale = 1;
		for (;;) {
			if (this.at >= this.bytes.length) throw new RangeError('awareness update ends early');
			const b = this.bytes[this.at++];
			n += (b & 0x7f) * scale;
			if (b < 0x80) return n;
			scale *= 128;
			if (scale > 2 ** 53) throw new RangeError('awareness number too long');
		}
	}

	text(): string {
		const length = this.uint();
		if (this.at + length > this.bytes.length) throw new RangeError('awareness update ends early');
		const out = new TextDecoder('utf-8', { fatal: true }).decode(this.bytes.subarray(this.at, this.at + length));
		this.at += length;
		return out;
	}
}

/** Writes lib0's variable-length unsigned integers and strings. */
function uint(out: number[], n: number): void {
	while (n > 0x7f) {
		out.push(0x80 | (n % 128));
		n = Math.floor(n / 128);
	}
	out.push(n);
}

type State = Record<string, unknown>;

/**
 * @description An awareness update with `fields` taken out of every state in it (ids, clocks and the other fields
 *   kept as they were; a removed client's `null` stays null). The same bytes when no state held any of them.
 * @returns null when `payload` isn't an awareness update (the caller drops it)
 * @example withoutFields(update, IN_HAND_FIELDS) // a reader's update, its place kept, its draft and motion gone
 */
export const withoutFields = (payload: Uint8Array, fields: readonly string[]): Uint8Array | null =>
	withStates(payload, (state) => (fields.some((f) => f in state) ? Object.fromEntries(Object.entries(state).filter(([key]) => !fields.includes(key))) : state));

/**
 * @description An awareness update whose every state says `user` of who sent it: for a sender that must not choose the name
 *   others see at its cursor.
 * @returns null when `payload` isn't an awareness update (the caller drops it)
 */
export const withUser = (payload: Uint8Array, user: { name: string; color: string }): Uint8Array | null => withStates(payload, (state) => ({ ...state, user }));

/**
 * @description An awareness update of a PDF with each person's name and pointer alone, for whom what they mark there isn't (the
 *   server's `marks-in-hand.ts`). While something is in hand the pointer is off the pages too: a pen's way is what it draws.
 *   Fields other than those it's made of are left out; what these hold isn't looked into. The same bytes when no state held more.
 * @returns null when `payload` isn't an awareness update (the caller drops it)
 */
export const pointerOnly = (payload: Uint8Array): Uint8Array | null => withStates(payload, (state) => (isPointerOnly(state) ? state : bare(state)));

const isObject = (value: unknown): value is State => !!value && typeof value === 'object' && !Array.isArray(value);
const isNothing = (value: unknown): boolean => value === undefined || value === null || (Array.isArray(value) && !value.length);
const hasOnly = (value: State, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));

function isPointerOnly(state: State): boolean {
	const { place, draft } = state;
	if (!isNothing(draft) || !hasOnly(state, ['user', ...Object.values(AWARENESS_FIELDS)])) return false;
	return isNothing(place) || (isObject(place) && isNothing(place.selected) && hasOnly(place, ['kind', 'at', 'selected']));
}

function bare({ user, place, draft, motion }: State): State {
	const isFree = isNothing(draft);
	return { user, place: isObject(place) ? { kind: place.kind, at: isFree ? place.at : null, selected: [] } : null, motion: isFree ? motion : null, draft: null };
}

/** An update with every state in it changed by `change`, which answers the same object to leave one as it is. */
function withStates(payload: Uint8Array, change: (state: State) => State): Uint8Array | null {
	try {
		const reader = new Reader(payload);
		const out: number[] = [];
		const count = reader.uint();
		uint(out, count);
		let changed = false;
		for (let i = 0; i < count; i++) {
			uint(out, reader.uint());
			uint(out, reader.uint());
			let json = reader.text();
			const state: unknown = JSON.parse(json);
			if (state && typeof state === 'object' && !Array.isArray(state)) {
				const next = change(state as State);
				if (next !== state) {
					json = JSON.stringify(next);
					changed = true;
				}
			}
			const bytes = new TextEncoder().encode(json);
			uint(out, bytes.length);
			for (const b of bytes) out.push(b);
		}
		if (reader.at !== payload.length) return null;
		return changed ? new Uint8Array(out) : payload;
	} catch (e) {
		// RECOVER: not an awareness update (bad bytes, bad JSON): answered as null, which the caller drops.
		if (e instanceof RangeError || e instanceof SyntaxError || e instanceof TypeError) return null;
		throw e;
	}
}
