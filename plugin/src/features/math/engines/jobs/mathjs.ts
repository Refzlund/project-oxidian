/*
	mathjs jobs. Runs only inside the maths worker (see `worker/main.ts`); importing this file from
	plugin code would put mathjs on the main thread.
*/

import { evaluate, format } from 'mathjs'
import type { JobTable } from '../../worker/serve'

export default {
	/**
	 * @description Smoke job: evaluates mathjs syntax and answers its text.
	 * @param expression - mathjs syntax, e.g. `det([[1, 2], [3, 4]])`
	 * @returns mathjs's own text for the answer, at 14 significant digits
	 * @throws the mathjs parse or evaluation error
	 */
	'mathjs.evaluate': (expression: string) => format(evaluate(expression), { precision: 14 })
} satisfies JobTable
