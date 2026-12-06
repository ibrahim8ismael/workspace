(() => {
  'use strict';

  const tileSize = 32;
  const stepDuration = 150;
  const directions = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
  const keys = {
    arrowup: 'north',
    w: 'north',
    arrowright: 'east',
    d: 'east',
    arrowdown: 'south',
    s: 'south',
    arrowleft: 'west',
    a: 'west',
  };
  const canvas = document.querySelector('#map');
  const ctx = canvas.getContext('2d');
  const location = document.querySelector('#location');
  const error = document.querySelector('#error');
  const overviewButton = document.querySelector('#overview');
  const portalButton = document.querySelector('#portal');
  const avatarSelect = document.querySelector('#avatar');
  const deskCount = document.querySelector('#desk-count');
  const deskSummary = document.querySelector('#desk-summary');
  const mapButtons = [...document.querySelectorAll('[data-map]')];
  const directionButtons = [...document.querySelectorAll('[data-direction]')];
  const controls = [
    ...mapButtons,
    ...directionButtons,
    overviewButton,
    portalButton,
    avatarSelect,
    deskCount,
  ];
  const lookup = ({ x, y }) => x + ',' + y;

  const images = new Map();
  const held = new Map();
  let maps;
  let avatars;
  let animations;
  let map;
  let originalMain;
  let deskLayouts;
  let floorPattern;
  let player;
  let facing = 'south';
  let queuedDirection;
  let route = [];
  let step;
  let camera;
  let overview = false;
  let focusWing = false;
  let requestId = 0;
  let walkStartedAt;
  let avatar;

  function loadImage(path) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        images.set(path, image);
        resolve();
      };
      image.onerror = () => reject(new Error('Missing image: ' + path));
      image.src = path;
    });
  }

  function walkable(x, y) {
    return (
      x >= 0 && y >= 0 && x < map.width && y < map.height && map.collision[y * map.width + x] === 0
    );
  }

  function canEnter({ x, y }) {
    return walkable(x, y) || map.portalTiles.has(lookup({ x, y }));
  }

  function enterMap(id, position = maps.get(id).spawns[0]) {
    map = maps.get(id);
    player = { x: position.x, y: position.y };
    focusWing = false;
    step = undefined;
    route = [];
    queuedDirection = undefined;
    walkStartedAt = undefined;
    for (const button of mapButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.map === id));
    }
  }

  function findRoute(targets) {
    const targetTiles = new Set(targets.map(lookup));
    const first = step?.to ?? player;
    const start = lookup(first);
    const previous = new Map([[start, null]]);
    const queue = [first];

    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      const key = lookup(current);
      if (targetTiles.has(key)) {
        const path = [];
        for (let edge = previous.get(key); edge; edge = previous.get(edge.from)) {
          path.push(edge.direction);
        }
        return path.reverse();
      }
      for (const [direction, [dx, dy]] of Object.entries(directions)) {
        const next = { x: current.x + dx, y: current.y + dy };
        const nextKey = lookup(next);
        if (!canEnter(next) || previous.has(nextKey)) continue;
        if (map.portalTiles.has(nextKey) && !targetTiles.has(nextKey)) continue;
        previous.set(nextKey, { from: key, direction });
        queue.push(next);
      }
    }
    return null;
  }

  function startStep(direction, now) {
    facing = direction;
    const [dx, dy] = directions[direction];
    const to = { x: player.x + dx, y: player.y + dy };
    if (!canEnter(to)) return;
    step = { to, startedAt: now };
    walkStartedAt ??= now;
  }

  function update(now) {
    requestId = 0;
    if (step && now - step.startedAt >= stepDuration) {
      player = step.to;
      step = undefined;
      const portal = map.portalTiles.get(lookup(player));
      if (portal) {
        enterMap(portal.targetMap, { x: portal.targetX, y: portal.targetY });
      } else if (focusWing) {
        const { wing, connection } = map.deskLayout;
        focusWing =
          player.x >= wing.x &&
          player.x < wing.x + wing.width &&
          player.y >= wing.y &&
          player.y <= connection.toY;
      }
    }
    if (!step) {
      const direction = queuedDirection ?? [...held.values()].at(-1) ?? route.shift();
      queuedDirection = undefined;
      if (direction) startStep(direction, now);
      if (!step) walkStartedAt = undefined;
    }

    draw(now);
    if (step || held.size || route.length) requestDraw();
  }

  function requestDraw() {
    if (!requestId) requestId = requestAnimationFrame(update);
  }

  function drawDeskWing({ connection, wing }) {
    const { x, y, width, height } = wing;
    const floor = (tx, ty, w, h) =>
      ctx.fillRect(tx * tileSize, ty * tileSize, w * tileSize, h * tileSize);
    ctx.fillStyle = '#322b36';
    floor(x, y, width, height);
    ctx.fillStyle = floorPattern;
    floor(x + 1, y + 1, width - 2, height - 2);
    floor(connection.x, connection.fromY, 1, connection.toY - connection.fromY + 1);
  }

  function draw(now) {
    const viewportWidth = canvas.clientWidth;
    const viewportHeight = canvas.clientHeight;
    if (!viewportWidth || !viewportHeight) return;
    const dpr = window.devicePixelRatio || 1;
    const backingWidth = Math.round(viewportWidth * dpr);
    const backingHeight = Math.round(viewportHeight * dpr);
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
    }
    const progress = step ? Math.min(1, (now - step.startedAt) / stepDuration) : 0;
    const x = player.x + (step ? (step.to.x - player.x) * progress : 0);
    const y = player.y + (step ? (step.to.y - player.y) * progress : 0);
    const footX = (x + 0.5) * tileSize;
    const footY = (y + 1) * tileSize;
    const worldWidth = map.width * tileSize;
    const worldHeight = map.height * tileSize;
    const fit = Math.min(viewportWidth / worldWidth, viewportHeight / worldHeight);
    const wing = focusWing && map.deskLayout?.wing;
    const zoom = wing
      ? Math.min(
          viewportWidth / ((wing.width + 4) * tileSize),
          viewportHeight / ((wing.height + 6) * tileSize),
        )
      : overview
        ? fit
        : Math.max(fit, 1.25);
    const clamp = (world, screen, at) =>
      world * zoom <= screen
        ? (screen - world * zoom) / 2
        : Math.max(screen - world * zoom, Math.min(0, screen / 2 - at * zoom));
    camera = {
      zoom,
      left: clamp(worldWidth, viewportWidth, wing ? (wing.x + wing.width / 2) * tileSize : footX),
      top: clamp(
        worldHeight,
        viewportHeight,
        wing ? (wing.y + (wing.height + 4) / 2) * tileSize : footY,
      ),
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#14212a';
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);
    ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, camera.left * dpr, camera.top * dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(images.get(map.background), 0, 0);
    if (map.deskLayout?.wing) drawDeskWing(map.deskLayout);

    const animation = animations.walk[facing];
    const frame =
      walkStartedAt === undefined
        ? animations.idle[facing]
        : animation.sequence[
            Math.floor((now - walkStartedAt) / (1000 / animation.fps)) % animation.sequence.length
          ];
    const [frameWidth, frameHeight] = avatar.frameSize;
    const drawAvatar = () => {
      ctx.drawImage(
        images.get('avatars/' + avatar.file),
        frame * frameWidth,
        0,
        frameWidth,
        frameHeight,
        Math.round(footX - frameWidth / 2),
        Math.round(footY - frameHeight),
        frameWidth,
        frameHeight,
      );
    };
    let avatarDrawn = false;
    for (const object of map.objects) {
      if (!avatarDrawn && object.bottom > footY) {
        drawAvatar();
        avatarDrawn = true;
      }
      ctx.drawImage(
        images.get(object.image),
        object.left,
        object.top,
        object.drawWidth,
        object.drawHeight,
      );
    }
    if (!avatarDrawn) drawAvatar();
    if (map.foreground) ctx.drawImage(images.get(map.foreground), 0, 0);

    ctx.fillStyle = '#53c4fd55';
    ctx.strokeStyle = '#6cdbff';
    ctx.lineWidth = overview ? 1 / zoom : 2;
    for (const portal of map.portals) {
      ctx.fillRect(portal.x * tileSize + 2, portal.y * tileSize + 2, 28, 28);
      ctx.strokeRect(portal.x * tileSize + 2, portal.y * tileSize + 2, 28, 28);
    }
    const status = map.name + ' · ' + player.x + ', ' + player.y;
    if (location.textContent !== status) location.textContent = status;
    Object.assign(canvas.dataset, { map: map.id, x: player.x, y: player.y, facing, frame });
  }

  function bindControls() {
    window.addEventListener('keydown', (event) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.target instanceof HTMLSelectElement
      )
        return;
      const key = event.key.toLowerCase();
      const direction = keys[key];
      if (!direction) return;
      event.preventDefault();
      if (held.has(key)) return;
      held.set(key, direction);
      route = [];
      queuedDirection = direction;
      requestDraw();
    });
    window.addEventListener('keyup', (event) => held.delete(event.key.toLowerCase()));
    window.addEventListener('blur', () => {
      held.clear();
      queuedDirection = undefined;
    });
    for (const button of directionButtons) {
      button.addEventListener('click', () => {
        route = [];
        queuedDirection = button.dataset.direction;
        requestDraw();
      });
    }
    for (const button of mapButtons) {
      button.addEventListener('click', () => {
        held.clear();
        enterMap(button.dataset.map);
        canvas.focus();
        requestDraw();
      });
    }
    avatarSelect.addEventListener('change', () => {
      avatar = avatars.get(avatarSelect.value);
      canvas.focus();
      requestDraw();
    });
    deskCount.addEventListener('change', () => {
      const deskLayout = deskLayouts.get(Number(deskCount.value));
      held.clear();
      maps.set(
        'office-main',
        deskLayout.wing
          ? prepareFloor({
              ...originalMain,
              deskLayout,
              collisions: deskLayout.collision,
              objects: [...originalMain.objects, ...deskLayout.objects],
            })
          : prepareFloor(originalMain),
      );
      enterMap('office-main', deskLayout.entrance);
      setOverview(false);
      focusWing = Boolean(deskLayout.wing);
      showDeskSummary(deskLayout);
      canvas.focus();
      requestDraw();
    });
    overviewButton.addEventListener('click', () => {
      focusWing = false;
      setOverview(!overview);
      canvas.focus();
      requestDraw();
    });
    portalButton.addEventListener('click', () => {
      route = findRoute(map.portals) ?? [];
      focusWing = false;
      canvas.focus();
      requestDraw();
    });
    canvas.addEventListener('click', (event) => {
      const bounds = canvas.getBoundingClientRect();
      const x = Math.floor((event.clientX - bounds.left - camera.left) / (tileSize * camera.zoom));
      const y = Math.floor((event.clientY - bounds.top - camera.top) / (tileSize * camera.zoom));
      if (canEnter({ x, y })) route = findRoute([{ x, y }]) ?? [];
      requestDraw();
    });
    new ResizeObserver(requestDraw).observe(canvas);
  }

  function setOverview(enabled) {
    overview = enabled;
    overviewButton.setAttribute('aria-pressed', String(overview));
    overviewButton.textContent = overview ? 'Follow avatar' : 'Show whole map';
  }

  function showDeskSummary({ count, wing, addedDesks }) {
    const floor = originalMain.dimensions.join(' × ') + ' tiles';
    deskSummary.textContent = wing
      ? 'Proposed · ' +
        count +
        ' desks · North wing ' +
        wing.width +
        ' × ' +
        wing.height +
        ' tiles (' +
        addedDesks.length +
        ' new) · Main floor ' +
        floor
      : 'Original · ' + count + ' desks · Main floor ' + floor;
  }

  function prepareFloor(floor) {
    const [width, height] = floor.dimensions;
    const collision = Uint8Array.from(atob(floor.collisions), (char) => char.charCodeAt(0));
    const portalTiles = new Map(floor.portals.map((portal) => [lookup(portal), portal]));
    const objects = floor.objects
      .filter(({ image }) => image)
      .map((object) => {
        const image = images.get(object.image);
        const left = object.x * tileSize + (object.offsetX ?? 0);
        const top = object.y * tileSize + (object.offsetY ?? 0);
        const drawWidth = object.width ? object.width * tileSize : image.naturalWidth;
        const drawHeight = object.height ? object.height * tileSize : image.naturalHeight;
        const bottom = object.depthY === undefined ? top + drawHeight : object.depthY * tileSize;
        return { ...object, left, top, drawWidth, drawHeight, bottom };
      });
    objects.sort((a, b) => a.bottom - b.bottom || (a.zIndex ?? 0) - (b.zIndex ?? 0));
    return { ...floor, width, height, collision, portalTiles, objects };
  }

  async function start() {
    const data = globalThis.gatherPreviewData;
    if (!ctx || !data) throw new Error('Extract the whole folder before opening the preview.');
    const paths = new Set(data.avatars.map(({ file }) => 'avatars/' + file));
    for (const { background, foreground, objects } of data.maps) {
      for (const path of [background, foreground, ...objects.map(({ image }) => image)]) {
        if (path) paths.add(path);
      }
    }
    await Promise.all([...paths].map(loadImage));
    originalMain = data.maps.find(({ id }) => id === 'office-main');
    maps = new Map(data.maps.map((floor) => [floor.id, prepareFloor(floor)]));
    deskLayouts = new Map(data.deskLayouts.map((layout) => [layout.count, layout]));
    const floorSample = document.createElement('canvas');
    floorSample.width = tileSize * 2;
    floorSample.height = tileSize;
    floorSample
      .getContext('2d')
      .drawImage(
        images.get(originalMain.background),
        20 * tileSize,
        31 * tileSize,
        floorSample.width,
        floorSample.height,
        0,
        0,
        floorSample.width,
        floorSample.height,
      );
    floorPattern = ctx.createPattern(floorSample, 'repeat');
    deskCount.replaceChildren(
      ...data.deskLayouts.map(
        ({ count, wing }) => new Option(wing ? String(count) : count + ' · Original', count),
      ),
    );
    showDeskSummary(data.deskLayouts[0]);
    avatars = new Map(data.avatars.map((entry) => [entry.file, entry]));
    animations = { idle: data.idle, walk: data.walk };
    avatar = avatars.get(avatarSelect.value);
    enterMap('office-main');
    bindControls();
    for (const control of controls) control.disabled = false;
    requestDraw();
  }

  for (const control of controls) control.disabled = true;
  start().catch((failure) => {
    error.textContent = failure.message;
    error.hidden = false;
    location.textContent = 'Preview unavailable';
  });
})();
