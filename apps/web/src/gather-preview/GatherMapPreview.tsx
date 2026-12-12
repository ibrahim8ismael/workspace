import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { TILE_SIZE_PX as TILE_SIZE, canStep, createTileCollision } from '@gather/world';
import type { TilePoint, WorldBounds } from '@gather/world';
import floorsJson from '../../../../gather map/50-helloworld/atlas-data.json';
import { readPreview } from '../../commons-preview/data';
import { workspaceRoute } from '../../commons-preview/workspace-navigation';
import './gather-map-preview.css';

type Floor = (typeof floorsJson)[number];
type MapSource = {
  id: string;
  dimensions: [number, number];
  collisions: string;
  spawns: { x: number; y: number; spawnId?: string }[];
  portals: {
    x: number;
    y: number;
    targetX: number;
    targetY: number;
    targetMap: string;
  }[];
};
type LoadedFloor = {
  floor: Floor;
  background: HTMLImageElement;
  foreground?: HTMLImageElement;
  objects: { object: Floor['objects'][number]; image: HTMLImageElement }[];
};
type Facing = 'north' | 'east' | 'south' | 'west';

const floors = floorsJson as Floor[];
const sourceMaps = import.meta.glob<MapSource>('../../../../gather map/50-helloworld/maps/*.json', {
  eager: true,
  import: 'default',
});
const media = import.meta.glob<string>('../../../../gather map/50-helloworld/media/*.png', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
});
const mediaPrefix = '../../../../gather map/50-helloworld/';
const images = new Map<string, Promise<HTMLImageElement>>();
const byMapId = new Map(Object.values(sourceMaps).map((map) => [map.id, map]));
const targetFloor = (mapId: string) => floors.find((floor) => floor.id === mapId);
const urlFor = (path: string) => media[`${mediaPrefix}${path}`];

function image(path: string) {
  let pending = images.get(path);
  if (!pending) {
    pending = new Promise((resolve, reject) => {
      const asset = new Image();
      asset.onload = () => resolve(asset);
      asset.onerror = () => reject(new Error(`Could not load Gather map asset ${path}`));
      asset.src = path.startsWith('media/') ? (urlFor(path) ?? '') : path;
    });
    images.set(path, pending);
  }
  return pending;
}

function mapCollision(map: MapSource) {
  const [width, height] = map.dimensions;
  const bytes = Uint8Array.from(atob(map.collisions), (character) => character.charCodeAt(0));
  if (bytes.length !== width * height) throw new Error(`Invalid collision grid for ${map.id}`);
  // Gather marks the main floor's outbound portal tiles as solid. In this preview,
  // stepping onto one transfers immediately instead of leaving the avatar on it.
  const portalCells = new Set(map.portals.map(({ x, y }) => y * width + x));
  const blockedTiles: TilePoint[] = [];
  for (let index = 0; index < width * height; index += 1) {
    if (bytes[index] && !portalCells.has(index)) {
      blockedTiles.push({ tx: index % width, ty: Math.floor(index / width) });
    }
  }
  const bounds: WorldBounds = { width: width * TILE_SIZE, height: height * TILE_SIZE };
  return { bounds, collision: createTileCollision({ blockedTiles }) };
}

function initialTile(map: MapSource): TilePoint {
  const candidates = [...map.spawns].sort(
    (a, b) => Number(Boolean(a.spawnId)) - Number(Boolean(b.spawnId)),
  );
  const { bounds, collision } = mapCollision(map);
  const spawn = candidates.find(({ x, y }) => !collision.blockedTiles.has(`${x},${y}`));
  if (spawn) return { tx: spawn.x, ty: spawn.y };
  for (let ty = 1; ty < map.dimensions[1] - 1; ty += 1)
    for (let tx = 1; tx < map.dimensions[0] - 1; tx += 1)
      if (canStep({ tx: tx - 1, ty }, { tx, ty }, bounds, collision)) return { tx, ty };
  return { tx: 1, ty: 1 };
}

function loadFloor(
  floor: Floor,
  avatarFrames: ReturnType<typeof readPreview>['avatarFrames'],
): Promise<LoadedFloor> {
  const objectPaths = [...floor.objects]
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
    .map(async (object) => ({ object, image: await image(object.normal) }));
  return Promise.all([
    image(floor.background),
    floor.foreground ? image(floor.foreground) : Promise.resolve(undefined),
    Promise.all(objectPaths),
    Promise.all(avatarFrames.map((frame) => image(frame.url))),
  ]).then(([background, foreground, objects]) => ({ floor, background, foreground, objects }));
}

export function GatherMapPreview() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const moveQueue = useRef<TilePoint[]>([]);
  const [floorId, setFloorId] = useState('office-main');
  const [position, setPosition] = useState<TilePoint>(() =>
    initialTile(byMapId.get('office-main')!),
  );
  const [facing, setFacing] = useState<Facing>('south');
  const [loadedFloors, setLoadedFloors] = useState<Map<string, LoadedFloor>>(() => new Map());
  const [zoom, setZoom] = useState(0.48);
  const [zonesVisible, setZonesVisible] = useState(false);
  const [status, setStatus] = useState('Preparing the original map art…');
  const [tileDetails, setTileDetails] = useState(
    'Use WASD / arrow keys to walk. Click a tile to pathfind.',
  );
  const previewAssets = useMemo(() => readPreview(), []);
  const activeFloor = floors.find((floor) => floor.id === floorId)!;
  const source = byMapId.get(floorId)!;
  const { bounds, collision } = useMemo(() => mapCollision(source), [source]);
  const loaded = loadedFloors.get(floorId);
  const avatarFrames = previewAssets.avatarFrames;

  useEffect(() => {
    let cancelled = false;
    setStatus(`Loading ${activeFloor.name}…`);
    void loadFloor(activeFloor, avatarFrames)
      .then((data) => {
        if (cancelled) return;
        setLoadedFloors((current) => new Map(current).set(activeFloor.id, data));
        setStatus(
          `${activeFloor.name} · ${activeFloor.width} × ${activeFloor.height} tiles · ${activeFloor.objects.length} original assets`,
        );
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setStatus(error instanceof Error ? error.message : 'Could not load the map assets.');
      });
    return () => {
      cancelled = true;
    };
  }, [activeFloor, avatarFrames]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !loaded) return;
    const { floor, background, foreground, objects } = loaded;
    canvas.width = floor.width * TILE_SIZE;
    canvas.height = floor.height * TILE_SIZE;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(background, 0, 0, canvas.width, canvas.height);
    for (const { object, image: objectImage } of objects) {
      const { x, y, offsetX = 0, offsetY = 0 } = object;
      context.drawImage(
        objectImage,
        x * TILE_SIZE + offsetX,
        y * TILE_SIZE + offsetY,
        (object.width ?? objectImage.naturalWidth / TILE_SIZE) * TILE_SIZE,
        (object.height ?? objectImage.naturalHeight / TILE_SIZE) * TILE_SIZE,
      );
    }
    if (foreground) context.drawImage(foreground, 0, 0, canvas.width, canvas.height);
    if (zonesVisible) {
      for (const zone of floor.zones) {
        const { left, top, right, bottom } = zone.bounds;
        context.globalAlpha = 0.18;
        context.fillStyle =
          zone.category === 'desk'
            ? '#2781ff'
            : ['focus', 'one-to-one', 'small-meeting-table', 'room-library', 'all-hands'].includes(
                  zone.category,
                )
              ? '#c157b8'
              : '#35a475';
        context.fillRect(
          left * TILE_SIZE,
          top * TILE_SIZE,
          (right - left + 1) * TILE_SIZE,
          (bottom - top + 1) * TILE_SIZE,
        );
        context.globalAlpha = 1;
      }
    }
    const frame =
      avatarFrames.find((item) => item.frameId.endsWith(`stand-${facing}`)) ?? avatarFrames[0]!;
    const avatar = images.get(frame.url);
    void avatar?.then((sprite) => {
      if (canvasRef.current !== canvas) return;
      const screenX = position.tx * TILE_SIZE + TILE_SIZE / 2 - frame.footOrigin.x;
      const screenY = (position.ty + 1) * TILE_SIZE - frame.footOrigin.y;
      context.drawImage(sprite, screenX, screenY, frame.width, frame.height);
      context.fillStyle = '#101a2b';
      context.font = 'bold 11px system-ui';
      context.fillText(
        'You',
        position.tx * TILE_SIZE + TILE_SIZE / 2 - 9,
        position.ty * TILE_SIZE - 3,
      );
    });
    context.strokeStyle = 'rgba(255,255,255,.28)';
    context.lineWidth = 1;
    const tx = position.tx * TILE_SIZE;
    const ty = position.ty * TILE_SIZE;
    context.strokeRect(tx + 1, ty + 1, TILE_SIZE - 2, TILE_SIZE - 2);
    const viewport = canvas.parentElement;
    viewport?.scrollTo({
      left: Math.max(0, (position.tx + 0.5) * TILE_SIZE * zoom - viewport.clientWidth / 2),
      top: Math.max(0, (position.ty + 0.5) * TILE_SIZE * zoom - viewport.clientHeight / 2),
    });
  }, [avatarFrames, facing, loaded, position, zonesVisible, zoom]);

  function moveTo(next: TilePoint) {
    if (!canStep(position, next, bounds, collision)) return false;
    setPosition(next);
    if (next.tx > position.tx) setFacing('east');
    else if (next.tx < position.tx) setFacing('west');
    else if (next.ty > position.ty) setFacing('south');
    else if (next.ty < position.ty) setFacing('north');
    setTileDetails(`Tile ${next.tx}, ${next.ty} · master collision engine: walkable`);
    const portal = source.portals.find((item) => item.x === next.tx && item.y === next.ty);
    if (portal) {
      const destination = targetFloor(portal.targetMap);
      const targetMap = byMapId.get(portal.targetMap);
      if (!destination || !targetMap) return true;
      moveQueue.current = [];
      setFloorId(destination.id);
      setPosition({ tx: portal.targetX, ty: portal.targetY });
      setTileDetails(`Portal → ${destination.name} · ${portal.targetX}, ${portal.targetY}`);
    }
    return true;
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      const delta: Record<string, [number, number, Facing]> = {
        arrowup: [0, -1, 'north'],
        w: [0, -1, 'north'],
        arrowright: [1, 0, 'east'],
        d: [1, 0, 'east'],
        arrowdown: [0, 1, 'south'],
        s: [0, 1, 'south'],
        arrowleft: [-1, 0, 'west'],
        a: [-1, 0, 'west'],
      };
      const move = delta[key];
      if (!move) return;
      event.preventDefault();
      moveQueue.current = [];
      const next = { tx: position.tx + move[0], ty: position.ty + move[1] };
      setFacing(move[2]);
      moveTo(next);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = moveQueue.current.shift();
      if (next && !moveTo(next)) moveQueue.current = [];
    }, 115);
    return () => window.clearInterval(timer);
  });

  function navigateClick(event: MouseEvent<HTMLCanvasElement>) {
    if (!loaded) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const target = {
      tx: Math.floor(((event.clientX - rect.left) / rect.width) * activeFloor.width),
      ty: Math.floor(((event.clientY - rect.top) / rect.height) * activeFloor.height),
    };
    const route = workspaceRoute(position, target, bounds, collision, {
      occupied: new Set(),
      adjacent: false,
    });
    if (!route) {
      setTileDetails(`No walkable route to tile ${target.tx}, ${target.ty}`);
      return;
    }
    moveQueue.current = route;
    setTileDetails(`Following ${route.length}-step route · master pathfinder`);
  }

  function changeFloor(nextId: string) {
    const nextFloor = floors.find((floor) => floor.id === nextId);
    const nextMap = byMapId.get(nextId);
    if (!nextFloor || !nextMap) return;
    moveQueue.current = [];
    setFloorId(nextId);
    setPosition(initialTile(nextMap));
    setTileDetails(`Entered ${nextFloor.name}`);
  }

  return (
    <main className="gather-map-preview">
      <header className="gather-map-header">
        <div>
          <p className="gather-map-eyebrow">LOCAL MASTER TEST</p>
          <h1>50 Hello World</h1>
          <p>Original Gather V1 map art with this checkout’s shared collision and route logic.</p>
        </div>
        <a href="/" className="gather-map-exit">
          Back to app
        </a>
      </header>
      <section className="gather-map-toolbar" aria-label="Map controls">
        <label>
          Map{' '}
          <select value={floorId} onChange={(event) => changeFloor(event.target.value)}>
            {floors.map((floor) => (
              <option key={floor.id} value={floor.id}>
                {floor.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Zoom{' '}
          <input
            aria-label="Map zoom"
            type="range"
            min="0.28"
            max="0.85"
            step="0.01"
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
          />{' '}
          <span>{Math.round(zoom * 100)}%</span>
        </label>
        <label className="gather-zones-control">
          <input
            type="checkbox"
            checked={zonesVisible}
            onChange={(event) => setZonesVisible(event.target.checked)}
          />{' '}
          Zone overlay
        </label>
        <button
          type="button"
          onClick={() => {
            moveQueue.current = [];
            setPosition(initialTile(source));
          }}
        >
          Reset position
        </button>
      </section>
      <p className="gather-map-status" role="status">
        {status}
      </p>
      <div className="gather-map-controls-hint">
        Walk: <kbd>W</kbd>
        <kbd>A</kbd>
        <kbd>S</kbd>
        <kbd>D</kbd> or arrows · Click to pathfind · Walk into a portal to change maps
      </div>
      <div className="gather-map-viewport">
        {!loaded && <div className="gather-map-loading">Loading original Gather assets…</div>}
        <canvas
          ref={canvasRef}
          onClick={navigateClick}
          aria-label={`${activeFloor.name}, use arrow keys or WASD to move`}
          style={{
            width: loaded ? `${activeFloor.width * TILE_SIZE * zoom}px` : undefined,
            height: loaded ? `${activeFloor.height * TILE_SIZE * zoom}px` : undefined,
          }}
        />
      </div>
      <footer className="gather-map-footer">
        <span>{tileDetails}</span>
        <span>Local preview · no shared session or server state</span>
      </footer>
    </main>
  );
}
