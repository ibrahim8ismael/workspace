import { readFileSync, writeFileSync } from 'node:fs';
const folder = new URL('../gather map/50-helloworld/', import.meta.url);
const map = JSON.parse(readFileSync(new URL('maps/office-main.json', folder), 'utf8'));
const atlas = JSON.parse(readFileSync(new URL('atlas-data.json', folder), 'utf8'))[0];
const objects = Object.values(map.objects);
const desks = Object.entries(map.nooks)
  .filter(([, nook]) => nook.isDesk)
  .sort(([a], [b]) => Number(a.slice(5)) - Number(b.slice(5)))
  .map(([id, nook]) => {
    const cells = nook.nookCoords.coords;
    const furniture = objects.filter(
      ({ x, y, _name }) =>
        ['Desk with Drawers', 'Office Chair', 'Laptop'].includes(_name) &&
        cells.some((cell) => cell.x === x && cell.y === y),
    );
    const table = furniture.find((object) => object._name === 'Desk with Drawers');
    const chair = furniture.find((object) => object._name === 'Office Chair');
    if (!table || !chair) throw Error('Missing furniture for ' + id);
    return {
      label: nook.name,
      seat: { tx: chair.x, ty: chair.y },
      bounds: {
        tx: Math.min(...cells.map(({ x }) => x)),
        ty: Math.min(...cells.map(({ y }) => y)),
        width: Math.max(...cells.map(({ x }) => x)) - Math.min(...cells.map(({ x }) => x)) + 1,
        height: Math.max(...cells.map(({ y }) => y)) - Math.min(...cells.map(({ y }) => y)) + 1,
      },
      artwork: furniture.map(({ zIndex }) => zIndex),
      removable: cells
        .filter(
          ({ x, y }) =>
            x >= table.x && x < table.x + table.width && y >= table.y && y < table.y + table.height,
        )
        .map(({ x, y }) => ({ tx: x, ty: y })),
    };
  });
const [width, height] = map.dimensions;
const terrain = [...Buffer.from(map.collisions, 'base64').entries()]
  .filter(([, byte]) => byte !== 0)
  .map(([offset]) => offset);
const zones = atlas.zones
  .filter((zone) => zone.category === 'room-library')
  .map(({ name, bounds: { left, top, right, bottom } }, index) => ({
    zoneId: 'gather-meeting-' + (index + 1),
    label: name,
    bounds: { tx: left, ty: top, width: right - left + 1, height: bottom - top + 1 },
  }));
writeFileSync(
  new URL('../packages/world/src/gather-main-data.ts', import.meta.url),
  '// Generated with scripts/import-gather-main.mjs.\n' +
    'export const gatherMain = ' +
    JSON.stringify({ width, height, terrain, desks, zones }, null, 2) +
    ';\n',
);
