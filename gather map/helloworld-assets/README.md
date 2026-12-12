# helloworld local map and assets

Open preview.html from the extracted folder. It renders local object substitutes and
both local characters. Use the keyboard to move and the blue portals to change maps.
The background displays the exported collision grid. Yellow outlines mark placements
without a local object sprite. Interactive Gather objects retain their placement in
the source export.

manifest.json indexes the portable map JSON, PNG sprite paths, directional character
frames and feet anchors. PNGs are from the Open Office project's original PixelLab
exports. Their source notes are included. The original Gather references in source/
are provided for review of the source export. The runtime files and preview use
local paths. Original Gather backgrounds, objects and character art were excluded
because reuse permission was unverified.

The collision grid uses row-major bytes, base64-encoded in the map JSON.
Zero is walkable and one is blocked. Coordinates and sizes are in Gather tiles
and offsets are in source pixels. Object replacements are approximate.
