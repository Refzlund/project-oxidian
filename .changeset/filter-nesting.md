---
"@oxidian/filters": patch
---

Filters and formulas nested hundreds deep always get the same plain answer. Groups (`and`, `or`, `not`) more than 500 deep are refused as a filter nested too deep, and so is an expression more than 1000 steps deep in a rule. In a view's filter that part is listed as skipped, and in a base's formula there is no value.
