---
"@oxidian/plugin": patch
---

Drawings shared live are now live while things are still in hand. Others' pointers glide instead of jumping, played back every frame about 150 ms behind and drawn through your own camera, so panning never lags. Strokes appear as they're drawn. Text appears as it's typed, including in a newly placed box and a frame's name. Moves, resizes, turns, new shapes and lines, line labels, mind-map ideas and the eraser show as they're dragged. Nothing is saved, added to undo or written to the note until the gesture ends, as before. A dragged shape doesn't jump back when it's dropped. A preview left by a device that drops out mid-gesture disappears within about 1.5 s. Two people may drag the same shape at once, and both devices end up with the same result. While a shape is being dragged, its pointer costs about 1.2 times the messages it did before, and a still pointer costs nothing.

A preview that stops for a moment because of a network stall shows again once the other device is heard from. Opening a second pane of the same note no longer hides the second pane's previews from the others. A preview from another device that can't be drawn is left out for that person only, and everyone else's keep playing. An embed, picture or PDF part in someone else's preview is drawn as an empty box and never loaded.
