# Gather Classic human avatar sprite sheets

These three PNGs contain Gather's original image bytes. They were checked against
Gather's published app and visually inspected. See manifest.json for source URLs,
image dimensions, SHA-256 hashes and frame indexes.

- sdk-example.png contains the full clothed avatar rendered by Gather from its public SDK example outfit.
- gather-classic-fallback.png contains the animated human silhouette embedded in the Classic client.
- legacy-oldfemale-blue.png contains the legacy blue outfit referenced by the Classic client.

The two 512 × 64 sheets use 32 × 64 frames in one row. The Classic runtime plays
four entries at 7 fps for each walk direction. The sequence reuses the same middle
pose on alternating beats. Frame indexes start at zero.

| Direction | Walk sequence |
| --- | --- |
| South | 1, 0, 2, 0 |
| West | 4, 3, 5, 3 |
| North | 7, 6, 8, 6 |
| East | 10, 9, 11, 9 |

The legacy PNG uses 32 × 32 frames. Its four direction groups were visually
checked. The current runtime's playback timing is documented for the 32 × 64
sheets. This collection is a verified sample of human avatar artwork from
Gather Classic. Reuse rights for Gather-owned artwork have not been verified.
