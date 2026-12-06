# Gather map

Snapshot of the Gather Classic V1 `helloworld` Space. The SDK returned two maps, `office-main` and `office-socials`.

| Folder | Contents |
| --- | --- |
| `map-export/` | Gather map JSON, asset inventories, verification and the movement preview |
| `gather-v1-originals/` | Both maps with local media paths, 160 original PNGs and two original MP3s, including the pet walking sheet, plus three original human avatar sprite sheets and their frame metadata |
| `helloworld-assets/` | Local runtime maps, 39 original Open Office object sprites, 64 character frames and an offline preview |
| `tools/` | Local scripts used to discover maps, export, download and package the files, plus the SDK dependency lockfile |
| `archives/` | ZIP copies of the three deliverables |

Open [the Gather V1 walking preview](gather-v1-originals/preview.html) to explore both maps with their original backgrounds, objects, and Gather avatars. Walk with arrow keys or WASD, click a floor tile, or use the direction buttons. The blue tiles transfer you between the two maps.

Media manifests record file hashes and placements. The original human avatar samples came from the published Classic app and the public SDK example. Their four-direction walk sequences are in `gather-v1-originals/avatars/manifest.json`. Reuse rights for Gather-owned artwork have not been verified.

The source map JSON preserves map data and removes signed URL tokens and the object placers' account IDs. The downloaded media bytes are unchanged. The public branch omits workspace-specific session URLs for embedded tools. Credentials and installed dependencies are excluded. The scripts are saved for reproducibility. This snapshot was assembled from existing files without new Gather requests.
