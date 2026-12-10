import { canStep, createTileCollision, TILE_SIZE_PX } from './collision.js';
import { validateOfficeGeometry } from './geometry.js';
import { gatherMain } from './gather-main-data.js';
import type { OfficeGeometry, TilePoint } from './types.js';

export const GATHER_MAIN_SIZE = { width: gatherMain.width, height: gatherMain.height };
export const GATHER_MIN_DESKS = 5;
export const GATHER_MAX_DESKS = gatherMain.desks.length;
const neighbors = [
  { tx: 0, ty: 1 },
  { tx: 0, ty: -1 },
  { tx: 1, ty: 0 },
  { tx: -1, ty: 0 },
];
const cell = ({ tx, ty }: TilePoint) => ty * gatherMain.width + tx;

export function gatherDeskArtworkToHide(count: number) {
  return new Set(gatherMain.desks.slice(count).flatMap(({ artwork }) => artwork));
}

export function compileGatherMain(count: number) {
  if (!Number.isInteger(count) || count < GATHER_MIN_DESKS || count > GATHER_MAX_DESKS)
    throw new RangeError(`Choose a desk count from ${GATHER_MIN_DESKS} to ${GATHER_MAX_DESKS}.`);
  const { width, height, terrain, desks, zones } = gatherMain;
  const clear = new Set(desks.slice(count).flatMap(({ removable }) => removable.map(cell)));
  const blockedTiles = terrain
    .filter((offset) => !clear.has(offset))
    .map((offset) => ({ tx: offset % width, ty: Math.floor(offset / width) }));
  const collision = createTileCollision({ blockedTiles });
  const bounds = { width: width * TILE_SIZE_PX, height: height * TILE_SIZE_PX };
  const active = desks.slice(0, count);
  const objects = Array.from({ length: Math.ceil(active.length / 10) }, (_, group) => {
    const objectId = `gather-desks-${group + 1}`;
    return {
      objectId,
      label: 'Gather desks',
      blockedTiles: [],
      seats: active.slice(group * 10, (group + 1) * 10).map(({ seat: tile }, index) => ({
        seatId: `${objectId}:${index}`,
        tile,
        exits: neighbors
          .map(({ tx, ty }) => ({ tx: tile.tx + tx, ty: tile.ty + ty }))
          .filter((exit) => canStep(tile, exit, bounds, collision)),
      })),
    };
  });
  const geometry = {
    mapId: 'workspace',
    tileSize: TILE_SIZE_PX,
    widthTiles: width,
    heightTiles: height,
    spawn: { x: 18.5 * TILE_SIZE_PX, y: 70.5 * TILE_SIZE_PX },
    blockedTiles,
    blockedEdges: [],
    objects,
    zones: zones.map((zone) => ({ ...zone, kind: 'meeting' as const })),
  } as const satisfies OfficeGeometry;
  return { geometry, validated: validateOfficeGeometry(geometry) };
}

export function gatherDeskDetails(index: number) {
  const desk = gatherMain.desks[index];
  if (!desk) throw new RangeError('Unknown Gather desk.');
  return { label: desk.label, claimArea: desk.bounds };
}
