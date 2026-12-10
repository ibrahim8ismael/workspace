import assert from 'node:assert/strict';

const maxColumns = 5;
const maxRows = 3;
const west = 7;
const south = 17;
const hallX = west + 1;
const hallBottom = 21;

export function makeHelloWorldDeskLayouts(source, renderObject) {
  const desks = Object.values(source.nooks).filter((nook) => nook.isDesk);
  assert.equal(desks.length, 6, 'The annex is based on the six-desk Hello World source');

  const template = [
    ['23', 'Desk with Drawers'],
    ['2B', 'Laptop'],
    ['2E', 'Office Chair'],
  ].map(([id, name]) => {
    const object = source.objects[id];
    assert.equal(object?._name, name, 'Expected the original Desk 2 furniture');
    return renderObject(object);
  });
  const desk = template[0];
  const [width, height] = source.dimensions;
  const baseCollision = Buffer.from(source.collisions, 'base64');
  assert.equal(baseCollision.length, width * height);

  const original = {
    count: desks.length,
    addedDesks: [],
    objects: [],
    collision: source.collisions,
  };

  return [
    original,
    ...Array.from({ length: maxColumns * maxRows }, (_, index) => {
      const additions = index + 1;
      const rows = Math.ceil(additions / maxColumns);
      const columns = Math.min(additions, maxColumns);
      const depth = 4 * rows + 2;
      const east = west + 4 * columns + 4;
      const north = south - depth;
      assert.ok(north >= 0 && east <= width && hallBottom < height);

      const collision = Buffer.from(baseCollision);
      const write = (x, y, value) => {
        collision[y * width + x] = value;
      };
      for (let y = north; y < south; y++) {
        for (let x = west; x < east; x++) {
          const wall = x === west || x === east - 1 || y === north || y === south - 1;
          write(x, y, Number(wall));
        }
      }
      for (let y = south - 1; y <= hallBottom; y++) write(hallX, y, 0);

      const addedDesks = [];
      const objects = [];
      for (let i = 0; i < additions; i++) {
        const x = west + 3 + (i % maxColumns) * 4;
        const y = south - 4 - Math.floor(i / maxColumns) * 4;
        for (let dy = 0; dy < desk.height; dy++) {
          for (let dx = 0; dx < desk.width; dx++) {
            write(x + dx, y + dy, baseCollision[(desk.y + dy) * width + desk.x + dx]);
          }
        }
        addedDesks.push({ id: desks.length + i + 1, x, y, seat: { x: x + 1, y: y + 2 } });
        const [, laptop, chair] = template;
        objects.push(
          { ...desk, x, y },
          { ...laptop, x: x + laptop.x - desk.x, y, depthY: y + desk.height },
          { ...chair, x: x + chair.x - desk.x, y: y + chair.y - desk.y },
        );
      }

      const layout = {
        count: desks.length + additions,
        addedDesks,
        objects,
        collision: collision.toString('base64'),
        wing: { x: west, y: north, width: east - west, height: depth, rows },
        connection: { x: hallX, fromY: south - 1, toY: hallBottom },
        entrance: { x: hallX, y: south - 2 },
      };
      checkReachability(source, collision, layout);
      return layout;
    }),
  ];
}

function checkReachability(source, collision, { addedDesks, entrance, count }) {
  const [width, height] = source.dimensions;
  const index = ({ x, y }) => y * width + x;
  const start = source.spawns[0];
  const seen = new Set([index(start)]);
  const pending = [start];
  assert.equal(collision[index(start)], 0);
  for (let i = 0; i < pending.length; i++) {
    const { x, y } = pending[i];
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ]) {
      const next = { x: x + dx, y: y + dy };
      if (next.x < 0 || next.x >= width || next.y < 0 || next.y >= height) continue;
      const tile = index(next);
      if (collision[tile] !== 0 || seen.has(tile)) continue;
      seen.add(tile);
      pending.push(next);
    }
  }
  for (const tile of [entrance, ...addedDesks.map(({ seat }) => seat), ...source.portals]) {
    assert.ok(
      seen.has(index(tile)),
      'Unreachable tile at ' + count + ' desks: ' + JSON.stringify(tile),
    );
  }
}
