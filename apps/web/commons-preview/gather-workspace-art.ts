import { gatherDeskArtworkToHide, gatherFloorViewport, TILE_SIZE_PX } from '@gather/world';
import atlas from '../../../gather map/50-helloworld/atlas-data.json';

const base = '../../../gather map/50-helloworld/';
const media = import.meta.glob<string>('../../../gather map/50-helloworld/media/*.png', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
});
const main = atlas.find(({ id }) => id === 'office-main')!;

export function gatherWorkspaceArt(deskCount: number, original = false) {
  const viewport = gatherFloorViewport(deskCount, original);
  const hidden = gatherDeskArtworkToHide(deskCount);
  const sprites = main.objects
    .filter(({ zIndex }) => zIndex === undefined || !hidden.has(zIndex))
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  return [
    {
      path: main.background,
      x: 0,
      y: 0,
      width: main.width * TILE_SIZE_PX,
      height: main.height * TILE_SIZE_PX,
    },
    ...sprites.map(({ normal: path, x, y, offsetX, offsetY, width, height }) => ({
      path,
      x: x * TILE_SIZE_PX + (offsetX ?? 0),
      y: y * TILE_SIZE_PX + (offsetY ?? 0),
      width: width ? width * TILE_SIZE_PX : undefined,
      height: height ? height * TILE_SIZE_PX : undefined,
    })),
  ].map(({ path, ...sprite }) => {
    const url = media[base + path];
    if (!url) throw new Error('Missing Gather artwork: ' + path);
    return {
      ...sprite,
      x: sprite.x - viewport.tx * TILE_SIZE_PX,
      y: sprite.y - viewport.ty * TILE_SIZE_PX,
      key: 'gather-' + path,
      url,
    };
  });
}
