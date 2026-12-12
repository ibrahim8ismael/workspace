import { canStep, createTileCollision, TILE_SIZE_PX } from './collision.js';
import { validateOfficeGeometry } from './geometry.js';
import { gatherMain } from './gather-main-data.js';
import type { OfficeGeometry, TilePoint, TileRect } from './types.js';

export const GATHER_MAIN_SIZE = { width: gatherMain.width, height: gatherMain.height };
export const GATHER_RECEPTION = { tx: 18, ty: 70 } as const;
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

export type GatherFloorSize = 'fit' | 'compact-v1' | 'full';

export function gatherFloorViewport(count: number, size: GatherFloorSize = 'fit'): TileRect {
  // Old map hashes include the full geometry. Reproduce them until the owner
  // applies a new layout, even when the number of desks has not changed.
  if (size === 'compact-v1') {
    // Keep reception and at least one complete meeting room. Expand along the
    // original desk banks as each row fills, without changing tile scale.
    if (count <= 6) return { tx: 10, ty: 47, width: 26, height: 28 };
    if (count <= 10) return { tx: 10, ty: 47, width: 33, height: 28 };
    if (count <= 16) return { tx: 10, ty: 47, width: 45, height: 28 };
    if (count <= 22) return { tx: 8, ty: 46, width: 57, height: 30 };
    if (count <= 44) return { tx: 8, ty: 39, width: 57, height: 37 };
  } else if (size === 'fit') {
    // Cut at the wall beside the last complete room. Retain the aisle above
    // the chairs, reception and its south wall, without the unused lawn.
    if (count <= 6) return { tx: 14, ty: 49, width: 22, height: 24 };
    if (count <= 8) return { tx: 13, ty: 49, width: 23, height: 24 };
    if (count <= 10) return { tx: 14, ty: 49, width: 29, height: 24 };
    if (count <= 14) return { tx: 13, ty: 48, width: 30, height: 25 };
    if (count <= 16) return { tx: 12, ty: 47, width: 31, height: 26 };
    if (count <= 22) return { tx: 13, ty: 47, width: 42, height: 26 };
    if (count <= 32) return { tx: 13, ty: 40, width: 42, height: 33 };
    if (count <= 44) return { tx: 13, ty: 39, width: 52, height: 34 };
  }
  return { tx: 0, ty: 0, ...GATHER_MAIN_SIZE };
}

export function compileGatherMain(count: number, size: GatherFloorSize = 'fit') {
  if (!Number.isInteger(count) || count < GATHER_MIN_DESKS || count > GATHER_MAX_DESKS)
    throw new RangeError(`Choose a desk count from ${GATHER_MIN_DESKS} to ${GATHER_MAX_DESKS}.`);
  const { terrain, desks, zones } = gatherMain;
  const { tx, ty, width, height } = gatherFloorViewport(count, size);
  const local = (tile: TilePoint) => ({ tx: tile.tx - tx, ty: tile.ty - ty });
  const clear = new Set(desks.slice(count).flatMap(({ removable }) => removable.map(cell)));
  const blockedTiles = terrain
    .filter((offset) => !clear.has(offset))
    .map((offset) =>
      local({
        tx: offset % GATHER_MAIN_SIZE.width,
        ty: Math.floor(offset / GATHER_MAIN_SIZE.width),
      }),
    )
    .filter((tile) => tile.tx >= 0 && tile.ty >= 0 && tile.tx < width && tile.ty < height);
  const collision = createTileCollision({ blockedTiles });
  const bounds = { width: width * TILE_SIZE_PX, height: height * TILE_SIZE_PX };
  const active = desks.slice(0, count);
  const objects = Array.from({ length: Math.ceil(active.length / 10) }, (_, group) => {
    const objectId = `gather-desks-${group + 1}`;
    return {
      objectId,
      label: 'Gather desks',
      blockedTiles: [],
      seats: active.slice(group * 10, (group + 1) * 10).map(({ seat }, index) => {
        const tile = local(seat);
        return {
          seatId: `${objectId}:${index}`,
          tile,
          exits: neighbors
            .map(({ tx, ty }) => ({ tx: tile.tx + tx, ty: tile.ty + ty }))
            .filter((exit) => canStep(tile, exit, bounds, collision)),
        };
      }),
    };
  });
  const geometry = {
    mapId: 'workspace',
    tileSize: TILE_SIZE_PX,
    widthTiles: width,
    heightTiles: height,
    spawn: {
      x: (GATHER_RECEPTION.tx + 0.5 - tx) * TILE_SIZE_PX,
      y: (GATHER_RECEPTION.ty + 0.5 - ty) * TILE_SIZE_PX,
    },
    blockedTiles,
    blockedEdges: [],
    objects,
    zones: zones
      .filter(
        ({ bounds: room }) =>
          room.tx >= tx &&
          room.ty >= ty &&
          room.tx + room.width <= tx + width &&
          room.ty + room.height <= ty + height,
      )
      .map((zone) => ({
        ...zone,
        bounds: { ...zone.bounds, ...local(zone.bounds) },
        kind: 'meeting' as const,
      })),
  } as const satisfies OfficeGeometry;
  return { geometry, validated: validateOfficeGeometry(geometry) };
}

export function gatherDeskDetails(index: number, seat: TilePoint) {
  const desk = gatherMain.desks[index];
  if (!desk) throw new RangeError('Unknown Gather desk.');
  return {
    label: desk.label,
    claimArea: {
      ...desk.bounds,
      tx: desk.bounds.tx + seat.tx - desk.seat.tx,
      ty: desk.bounds.ty + seat.ty - desk.seat.ty,
    },
  };
}
