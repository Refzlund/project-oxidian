---
"@oxidian/plugin": patch
---

A calendar view's Sort over a property that mixes yes/no values, numbers and text now orders those events the same way every time: yes/no first, then numbers, then text. Events with one kind of value sort as before. A Sort by a formula, or any property Bases reads as a number, now orders the numbers by size (2.25 before 2.5) rather than as text, and dates and durations by time.
