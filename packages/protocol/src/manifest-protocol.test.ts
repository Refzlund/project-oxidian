import { expect, test } from 'bun:test';
import { manifestProtocol } from './index';

test("a build's protocol is read from its manifest; a manifest without the field is from before it, which spoke 1", () => {
	expect(manifestProtocol('{"id":"project-oxidian","version":"0.2.0","oxidianProtocol":2}')).toBe(2);
	expect(manifestProtocol('{"id":"project-oxidian","version":"0.1.0"}')).toBe(1);
});

test("a manifest that can't be read is \"can't tell\" (null), never taken as compatible", () => {
	for (const text of ['', 'not json', '[]', 'null', '"text"', '{"oxidianProtocol":"1"}', '{"oxidianProtocol":1.5}', '{"oxidianProtocol":null}']) {
		expect(manifestProtocol(text)).toBeNull();
	}
});
