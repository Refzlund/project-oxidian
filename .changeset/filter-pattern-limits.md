---
"@oxidian/filters": patch
---

In a calendar view's filter or a base's formula, a regular expression longer than 1000 characters, or with groups nested more than 100 deep, is taken as one that can't be read: that part of the filter is listed as skipped, and the formula has no value. All of them in one filter, or in one base's formulas, may take 10,000 characters together, and one with the `u` flag counts more for each `\p{…}`, `\W` and the like; those past that are skipped too.
