---
"@oxidian/filters": patch
---

A long row of parts in one filter or formula (`a || b || c`, of any length) is always read. Only what stands inside something else has an end: more than 500 groups (`and`, `or`, `not`), or several hundred brackets, lists or functions, one inside the other. A sharing rule with more is refused when you save it, and says so. In a calendar view, a filter with more groups is refused as a whole; a part with too many brackets, lists or functions is listed as skipped, and a base's formula has no value.
