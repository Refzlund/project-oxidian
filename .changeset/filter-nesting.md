---
"@oxidian/filters": patch
---

A long row of parts in one filter or formula (`a || b || c`, of any length) is always read. Only what stands inside something else has an end: more than 500 groups (`and`, `or`, `not`), or some hundred brackets, lists or functions, one inside the other. A sharing rule with more is refused when you save it, and says so. In a calendar view's filter that part is listed as skipped, and a base's formula has no value.
