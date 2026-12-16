/*
	──────────────────────────────
	     The maths examples note
	──────────────────────────────
	What the command "Open maths examples" writes (`examples-note.ts`): the vault's Playground note
	"Maths showcase", without its saved variables (they are written again when the note is first saved).

	→ NOTE: copied from Projects/Oxidian/Playground/Maths showcase.md on 2026-12-13, with its first lines
	  written for a user rather than for the project, and two lines about the answer menu and Insert
	  function. Copy it again when the showcase grows.
*/

/** The examples note's Markdown. */
export const mathsExamples = `# Maths examples

What Oxidian's maths can do, in one note. Open it in Live Preview. Each line that ends in \`=\` shows its answer in orange after it.

- **Tab** right after the \`=\`, or a click on the answer, writes the answer into the note.
- **Right-click** an answer (or press and hold it on a phone) for what else it can do: show it as a fraction, find every solution, convert its unit, show its steps, or not calculate it at all. To bring a line you chose not to calculate back, right-click its formula, or the line, and choose **Calculate**.
- **Insert function…**, a command, finds a function by what it does: search "fraction" or "solve".
- **Ctrl+Space** at the start of a line lists every function. Typing a function's name and \`(\`, such as \`EXACTLY(\`, shows its arguments.
- A faint **?** after an \`=\` means the maths couldn't be worked out. Hover it to read why and how to write it instead (section 16).
- **Hover** an answer of EXPAND, FACTOR, SIMPLIFY, D, INTEGRAL or SOLVE to see the working, step by step.
- Some answers show **working…** for a moment. The maths engine works them out in the background, so typing never waits.

Every section uses only variables assigned above it, so the unknowns further down (\`$x\`, \`$y\`, \`$a\`…) stay unknowns.

---

## 1. Maths as written on paper

2 + 2 =

√16 + ∛27 =

5! + ABS(-5) =

3² + 4² =

2·3 × 4 ÷ 8 =

5 ± 2 =

½ * 6 =

1½ + ¾ =

EXACTLY(½ + ⅓) =

½ of 150 =

3⁄4 + ¼ =

sin(pi/2) =

1.26765060023e+30 / 2 =

3 > 2 =

## 2. Percentages and questions in words

20% of 150 =

150 + 20% =

half of 900 =

a third of 1200 =

⅓ of 1200 =

how many cups in a gallon =

what is 5 km in mi =

days until christmas =

what day is christmas =

## 3. Variables, and answers that follow them

**\\$price = 120**

**\\$qty = 3**

\\$price * \\$qty =

\\$price * \\$qty + 25% =

**\\$total = \\$price * \\$qty =**

The total is {{\\$total}}, and with tax it is {{=\\$total * 125%}}.

## 4. Equations solve themselves

Write an equation in bold, and its one unknown is solved:

**\\$width = 4**

**\\$width * \\$height = 10**

\\$height =

**\\$side ^ 2 = 49**

\\$side =

Two unknowns are solved together:

**\\$p + \\$q = 10**
**\\$p - \\$q = 2**

\\$p =

\\$q =

## 5. Exact answers and enormous numbers

1/3 + 1/6 =

EXACTLY(1/3 + 1/6) =

EXACTLY(2 ^ 100) =

EXACTLY(FACT(30)) =

EXACTLY(0.1 + 0.2) =

**\\$third = EXACTLY(1/3)**

\\$third * 3 =

## 6. Number theory

ISPRIME(EXACTLY(2^61 - 1)) =

FACTORINT(360) =

NEXTPRIME(EXACTLY(10^30)) =

MODPOW(7, 128, 13) =

MODINV(3, 11) =

DIVISORS(28) =

TOTIENT(36) =

EXACTLY(FIBONACCI(100)) =

PRIMEPI(1000) =

## 7. Complex numbers

(2 + 3i) * (1 - 1i) =

**\\$z = 3 + 4i**

\\$z * 2 =

IMABS(\\$z) =

IMSQRT(-4) =

IMCONJUGATE(\\$z) =

5 * IMEXP(0.9273i) =

## 8. Units, currencies, time zones and constants

5 km in mi =

2 cups in mL =

100 °F to °C =

3 ft + 20 cm =

10 kg * 9.81 m/s^2 =

5 km / 2 h =

1.5 GiB in MB =

3 weeks in days =

SIN(30°) =

20 °C + 9 Δ°F =

250 USD in DKK =

The currency line says **no rates yet** until the European Central Bank's daily rates have been fetched once. That happens the first time a note converts a currency.

2¾ cups in mL =

100 km/h in mph =

15:00 CET in PST =

15:00 CET + 2 hours =

CONST("c") * 2 s =

m_e * c₀² =

2026-12-24 - TODAY() =

## 9. Algebra with unknowns

SIMPLIFY((\\$x^2 - 1) / (\\$x - 1)) =

SIMPLIFY(SIN(\\$x)^2 + COS(\\$x)^2) =

EXPAND((\\$x + 2)^3) =

FACTOR(\\$x^2 - 5 * \\$x + 6) =

FACTOR(12) =

COLLECT(\\$a * \\$x + \\$b * \\$x + \\$c, \\$x) =

CANCEL((\\$x^2 + 2 * \\$x + 1) / (\\$x^2 - 1)) =

SUBS(\\$x^2 + 1, \\$x, 3) =

SIMPLIFY(EXPAND((\\$x + 1)^2) - \\$x^2) =

Hover the EXPAND and FACTOR answers to see each step and its rule. The command **Write the steps into the note**, run on one of those lines, writes the steps below it as a folded callout.

## 10. Calculus

D(\\$x^3 + SIN(\\$x), \\$x) =

D(\\$x^3, \\$x, 1, 2) =

GRADIENT(\\$x^2 * \\$y, {\\$x, \\$y}) =

INTEGRAL(\\$x^2, \\$x) =

INTEGRAL(\\$x^2, \\$x, 0, 1) =

INTEGRAL(EXP(-\\$x^2), \\$x, -∞, ∞) =

INTEGRAL(INTEGRAL(\\$x * \\$y, \\$y, 0, 1), \\$x, 0, 2) =

LIMIT(SIN(\\$x) / \\$x, \\$x, 0) =

LIMIT(1/\\$x, \\$x, 0, "+") =

TAYLOR(EXP(\\$x), \\$x, 0, 4) =

SUMOF(1 / \\$k^2, \\$k, 1, ∞) =

EXACTLY(SUMOF(1 / \\$k^2, \\$k, 1, ∞)) =

PRODUCTOF(\\$k, \\$k, 1, 10) =

## 11. Solving equations: every solution

SOLVE(\\$r^2 == 49, \\$r) =

SOLVE(\\$x^3 - 6 \\$x^2 + 11 \\$x - 6 == 0, \\$x) =

SOLVE(\\$x^2 + 1 == 0, \\$x) =

SOLVE(\\$x^2 - 2, \\$x) =

SOLVE(\\$a \\$x + 3 == 0, \\$x) =

SOLVE(1/\\$x >= 2, \\$x) =

SOLVE(\\$x^2 > 4, \\$x) =

SOLVE({\\$x^2 + \\$y^2 == 25, \\$x + \\$y == 7}, {\\$x, \\$y}) =

SOLVE(COS(\\$x) == \\$x, \\$x) =

A list of solutions works in every function:

COUNT(SOLVE(\\$x^3 - 6 \\$x^2 + 11 \\$x - 6 == 0, \\$x)) =

INDEX(SOLVE(\\$x^2 == 4, \\$x), 2) =

ABS(SOLVE(\\$x^2 == 4, \\$x)) =

A bold equation can hold a function, which keeps its own variable:

**INTEGRAL(\\$t^2, \\$t, 0, \\$top) = 9**

\\$top =

## 12. Matrices

**\\$M = {1, 2; 3, 4}**

DET(\\$M) =

INV(\\$M) =

EXACTLY(INV({1, 2; 3, 4})) =

MATMUL(\\$M, \\$M) =

\`*\` multiplies element by element, as in spreadsheets; MATMUL above is the matrix product:

\\$M * \\$M =

MPOWER(\\$M, 3) =

EIGENVALUES(\\$M) =

LINSOLVE(\\$M, {5; 6}) =

SOLVE(MMULT(\\$M, \\$v) == {5; 6}, \\$v) =

CROSS({1, 0, 0}, {0, 1, 0}) =

NORM({3, 4}) =

SVD(\\$M) =

## 13. Searching, fitting and transforms

MINIMIZE((\\$x - 2)^2 + 1, \\$x) =

MAXIMIZE(\\$x * \\$y, {\\$x, \\$y}, \\$x + \\$y == 10) =

FINDROOT(\\$x^3 - 2 * \\$x - 5, \\$x) =

CURVEFIT(\\$k * \\$x^2, \\$x, \\$k, {1, 2, 3}, {3, 12, 27}) =

INTERPOLATE({0, 1, 2}, {0, 1, 0}, {0.5, 1.5}, "spline") =

FFT({1, 2, 3, 4}) =

IFFT(FFT({1 + 1i, 2, 3})) =

## 14. Statistics

NORM.DIST(1.96, 0, 1, TRUE) =

NORM.INV(0.975, 0, 1) =

BINOM.DIST(3, 10, 0.5, FALSE) =

CONFIDENCE.NORM(0.05, 2.5, 50) =

GAMMA(5) =

ZETA(2) =

BESSELJ(1.5, 1) =

## 15. Differential equations

DSOLVE(D(\\$y, \\$t) == 2 * \\$y, \\$y, \\$t) =

DSOLVE(D(\\$y, \\$t) == 2 * \\$y, \\$y, \\$t, 0, 3) =

DSOLVE(D(\\$y, \\$t, 2) + 2 * D(\\$y, \\$t) + 5 * \\$y == 10, \\$y, \\$t, 0, {0, 0}) =

DSOLVE(D(\\$y, \\$t) == \\$y * (1 - \\$y), \\$y, \\$t, 0, 0.5) =

ODE(D(\\$y, \\$t, 2) == -\\$y, \\$y, \\$t, 0, {1, 0}, 2*PI(), 4) =

## 16. One language: a leading \`=\` is optional

Maths is one language everywhere, in notes, cells, drawings, plots and charts. It is Google Sheets' language, plus the notation on paper, with maths winning where the two disagree. Each pair below gives the same answer:

-2^2 =

=-2^2

2^3^2 =

=2^3^2

150 + 20% =

=150 + 20%

"Total: " & \\$total =

="Total: " & \\$total

Units, dates and written maths work after a leading \`=\` too:

=5 km in mi

=2026-12-24 - 2026-12-01

=½ * √16

Inside brackets, one \`=\` compares, as in a spreadsheet:

IF(\\$qty = 3, "three", "other") =

Anyone used to spreadsheets can keep writing formulas the spreadsheet way:

=SUM(123+24)

=NORM.DIST(1.96, 0, 1, TRUE)

=CONVERT(1, "in", "cm")

=BASE(255, 16)

{{=EXACTLY(0.1 + 0.2)}}

### When the maths can't be read

Rather than a wrong answer, or none at all, each of these shows a faint **?**. Hover it to see how to write it:

\\$nothing * 2 =

10 % 3 =

1,5 + 1 =

12:30 + 1 =

\\$qty 2 + 1 =

IF(\\$qty == 3, "three", "other") =

## 17. LaTeX formulas calculate too

$\\frac{1}{2} + \\frac{1}{3}$ =

$\\sqrt{3^2 + 4^2}$ =

$\\mathit{price} \\cdot 1.25$ =

$\\int_0^1 x^2 \\, dx$ =

$\\sum_{k=1}^{10} k^2$ =

$\\lim_{x \\to 0} \\frac{\\sin x}{x}$ =

$\\frac{d}{dx} x^3$ =

$\\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix}$ =

$5\\,\\mathrm{km} \\to \\mathrm{mi}$ =

$\\operatorname{SOLVE}(x^2=4, x)$ =

$\\operatorname{SOLVE}(\\{x+y=10, x-y=2\\}, \\{x, y\\})$ =

$100\\,\\mathrm{km}/\\mathrm{h} \\to \\mathrm{mph}$ =

The \`=\` may also go inside the formula, and a function may be written in capitals:

$\\frac{1}{2} + \\frac{1}{4}=$

$EXACTLY(\\frac12 \\cdot \\frac13)$ =

A formula inside a calculation counts as its value:

EXACTLY($\\frac12$ * $\\frac13$) =

A whole number before a fraction is a mixed number, as it looks:

$1\\frac{1}{2} + \\frac{1}{4}$ =

Percentages, dates and upright function names read as in a calculation:

$(150 + 20\\%)$ =

$150 + 20\\%$ =

$2026-12-24 - 2026-12-01$ =

$\\mathrm{round}(2.5)$ =

## 18. The maths editor

Every formula in this note is drawn as maths. Click one to edit it as maths, never as LaTeX. To write a new one, type \`$$\` in a line, or run **Insert maths**. Then try typing these inside the new formula:

- \`1/x\` gives a fraction with the cursor in the denominator, full size even in a line of text (the setting **Full-size fractions** makes it smaller).
- \`x^2\` gives a power; → leaves it.
- \`>=\` gives ≥, \`+-\` gives ±, \`->\` gives →, \`*\` gives · (in an empty power, \`z^*\`, it stays), and \`alpha\` and a space give α.
- \`sqrt\` and a space give √ with a box. \`int\` and a space give ∫ with boxes for the bounds and the dx: fill in 0, 1, x^2 and x, leave the formula, and type \` =\`. The answer is 1/3.
- \`5 km+3 km\`, then →, then \` =\` gives 8 km.
- \`2 in in cm\`, then →, then \` =\` gives 5.08 cm.
- \`solve(x^2=4,x)\`, typed straight through, then → and \` =\` gives -2, 2. The \`=\` leaves the power by itself.
- \`100 km/h to mph\`, then → and \` =\` gives 62.14 mph.
- \`exactly(1/2\` → \`*1/3)\`, then → and \` =\` gives 1/6.
- \`1 1/2\` (a space between) gives the mixed number 1½, and \` =\` gives 1.5.
- \`sum\` waits for the next key: \`sum(\` gives the spreadsheet's SUM, \`sum\` and a space give ∑ with boxes.

Try them on this line: 

Turn on **Maths palette** (Settings → Project Oxidian → Writing → Inline maths) for a button with templates, symbols and the common functions. It works in notes, in drawing text and in spreadsheet cells.

## 19. Plots

A curve with a slider: \`$amp\` comes from the note, and moving its slider changes only the plot.

**\\$amp = 2**

\`\`\`oxidian-plot
title: Waves
y = $amp * SIN($x)
y = $x^2 / 4 - 2
$x from -6 to 6
mark zeros, extremes, intersections
\`\`\`

Implicit curves and shaded regions:

\`\`\`oxidian-plot
$x^2 + $y^2 = 9
y < SIN($x)
$x^2 / 16 + $y^2 / 4 <= 1
\`\`\`

A heat map with its contour lines:

\`\`\`oxidian-plot
heat SIN($x) * COS($y)
contour SIN($x) * COS($y)
x from -5 to 5
y from -5 to 5
\`\`\`

A slope field with the solution curves through two points, and the same equation solved by ODE:

\`\`\`oxidian-plot
dy/dx = SIN($x) - $y
through (0, 1), (0, -2)
y = ODE(SIN($t) - $y, $y, $t, 0, 1, 10, 50)
\`\`\`

A vector field:

\`\`\`oxidian-plot
vector -$y, $x
\`\`\`

A polar rose and a parametric curve:

\`\`\`oxidian-plot
r = 3 * COS(4 * $θ)
x = 2 * COS($t)
y = SIN(2 * $t)
\`\`\`

A 3D surface. Drag it to turn it:

\`\`\`oxidian-plot
z = SIN(SQRT($x^2 + $y^2))
$x from -8 to 8
$y from -8 to 8
\`\`\`

A sphere with a helix around it:

\`\`\`oxidian-plot
x = COS($u) * SIN($v)
y = SIN($u) * SIN($v)
z = COS($v)
x = 1.3 * COS($t)
y = 1.3 * SIN($t)
z = $t / 5
$t from 0 to 6*PI()
\`\`\`

## 20. A chart that calculates

Its cells use the note's variables and maths functions:

\`\`\`oxidian-chart
{
	"title": "Maths in a chart",
	"description": "Each value is worked out from the note",
	"type": "column",
	"data": {"rows": [
		["Item", "Value"],
		["Total", "{{$total}}"],
		["Price × 1.25", "$price * 1.25"],
		["Primes below 1000", "PRIMEPI(1000)"],
		["−10 × DET(M)", "DET($M) * -10"],
		["Next prime after 100", "NEXTPRIME(100)"]
	]},
	"x": 0,
	"series": [{"column": 1, "color": "accent"}]
}
\`\`\`

## 21. In a spreadsheet

Spreadsheet cells read the same maths. Type \`=SOLVE($x^2 == 9, $x)\` into a cell, and the two solutions fill the cell and the one below it.

## 22. A function's letter is its own

Below an assignment of \`$x\`, the functions that work over a letter still treat it as their own:

**\\$x = 2**

\\$x^3 =

D(\\$x^3, \\$x) =

D(\\$x^3, \\$x, 1, \\$x) =

SOLVE(\\$x^2 == 9, \\$x) =

INTEGRAL(\\$x^2, \\$x, 0, 3) =

$\\frac{d}{dx} x^3$ =

## 23. Answers in embedded notes and previews

An embedded note shows its answers too, worked out with its own variables. Here is section 3 of this note, embedded:

![[#3. Variables, and answers that follow them]]

Hovering a link to a note with maths in it shows the answers in the preview as well: [[#5. Exact answers and enormous numbers]].
`
