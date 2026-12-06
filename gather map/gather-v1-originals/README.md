# helloworld — Gather Classic source media

Open [preview.html](preview.html) directly from the extracted folder to load both
original maps and choose a Gather avatar. Movement supports the arrow keys,
WASD, direction buttons, and clicking a floor tile. Use **Walk to portal** to
reach the nearest available crossing or walk onto a blue portal tile yourself.

The preview uses the exported collision data and draws each background, the
object images and avatar, then the foreground when present. Object interactions
and ambient audio are outside the walking preview.

This archive contains the two map JSON files and the original media bytes returned
by the Gather CDN for all 162 distinct media URLs explicitly referenced by those
maps. The JSON media fields point to local, content-addressed files. The manifest
records source paths, local files, checksums, and placement references. Signed
query strings are omitted from the manifest. Player placement account IDs are
omitted from the map JSON.

The package includes two backgrounds, one foreground, map-object graphics, a
pet animation sheet, and referenced audio. The pet's framing and animation
names are in summary.json and its complete animation metadata remains in
office-main.json. The avatars/ directory adds three original Gather human avatar sheets found
through the published app and SDK example, including the four-direction frame layout.

This is a local source-media backup. Availability on the CDN does not establish
reuse rights in a separate product.
