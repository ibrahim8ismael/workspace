import { describe, expect, it } from 'vitest';
import {
  compileWorkspaceLayout,
  containsTile,
  gatherDeskDetails,
  generateWorkspaceLayoutPreset,
  getWorkspaceLayoutProfile,
  GATHER_MIN_DESKS,
  GATHER_MAX_DESKS,
} from '../src/index.js';

const preset = 'gather-hello-world';

describe('Gather desk layouts', () => {
  it('keeps the editor, walkable floor and desk claims aligned at every capacity', () => {
    let previousArea = 0;
    for (let count = GATHER_MIN_DESKS; count <= GATHER_MAX_DESKS; count++) {
      const layout = generateWorkspaceLayoutPreset(preset, count);
      const { geometry } = compileWorkspaceLayout(layout, preset);
      const { size, receptionOrigin } = getWorkspaceLayoutProfile(preset, layout);
      expect(size).toEqual({ width: geometry.widthTiles, height: geometry.heightTiles });
      expect(geometry.spawn).toEqual({
        x: (receptionOrigin.tx + 0.5) * geometry.tileSize,
        y: (receptionOrigin.ty + 0.5) * geometry.tileSize,
      });
      expect(size.width * size.height).toBeGreaterThanOrEqual(previousArea);
      previousArea = size.width * size.height;
      expect(geometry.zones.length).toBeGreaterThan(0);
      const seats = geometry.objects.flatMap(({ seats }) => seats);
      expect(seats).toHaveLength(count);
      for (const [index, seat] of seats.entries()) {
        expect(seat.exits.length).toBeGreaterThan(0);
        expect(containsTile(gatherDeskDetails(index, seat.tile).claimArea, seat.tile)).toBe(true);
      }
    }
  });
  it.each([
    [5, 22, 24],
    [10, 29, 24],
    [15, 31, 26],
    [20, 42, 26],
    [27, 42, 33],
    [50, 87, 85],
  ])('fits %i desks to the active floor', (count, widthTiles, heightTiles) => {
    const layout = generateWorkspaceLayoutPreset(preset, count);
    expect(compileWorkspaceLayout(layout, preset).geometry).toMatchObject({
      widthTiles,
      heightTiles,
    });
  });
  it('retains the original floor for previously published small offices', () => {
    const layout = generateWorkspaceLayoutPreset(preset, 5);
    expect(compileWorkspaceLayout(layout, preset, 'full').geometry).toMatchObject({
      widthTiles: 87,
      heightTiles: 85,
    });
    expect(compileWorkspaceLayout(layout, preset).geometry).toMatchObject({
      widthTiles: 22,
      heightTiles: 24,
    });
  });
});
