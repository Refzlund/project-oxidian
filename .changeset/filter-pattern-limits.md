---
"@oxidian/filters": patch
---

In a view's filter or a base's formula, a regular expression longer than 1000 characters, or with groups nested more than 100 deep, is taken as one that can't be read: that part of the filter is listed as skipped, and the formula has no value.
