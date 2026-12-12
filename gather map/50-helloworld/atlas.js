(() => {
  'use strict';

  const floors = globalThis.gatherFiftyAtlas;
  const size = 32;
  const picker = document.querySelector('#floor');
  const canvas = document.querySelector('#map');
  const zones = document.querySelector('#zones');
  const full = document.querySelector('#full');
  const details = document.querySelector('#details');
  const context = canvas.getContext('2d');
  const images = new Map();
  let active;
  let ready;

  function load(path) {
    if (!path) return Promise.resolve();
    if (!images.has(path)) {
      images.set(
        path,
        new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error('Missing map media: ' + path));
          image.src = path;
        }),
      );
    }
    return images.get(path);
  }

  const meeting = new Set([
    'focus',
    'one-to-one',
    'small-meeting-table',
    'room-library',
    'all-hands',
  ]);

  function color(category) {
    if (category === 'desk') return '#387de0';
    return meeting.has(category) ? '#c157b8' : '#51996c';
  }

  function drawBounds(bounds, stroke, label) {
    if (!bounds) return;
    const { left, top, right, bottom } = bounds;
    const x = left * size;
    const y = top * size;
    const w = (right - left + 1) * size;
    const h = (bottom - top + 1) * size;
    context.globalAlpha = 0.22;
    context.fillStyle = stroke;
    context.fillRect(x, y, w, h);
    context.globalAlpha = 1;
    context.strokeStyle = stroke;
    context.lineWidth = 4;
    context.strokeRect(x + 2, y + 2, w - 4, h - 4);
    if (label) {
      context.font = 'bold 29px system-ui';
      const textWidth = context.measureText(label).width;
      context.fillStyle = '#202c37';
      context.fillRect(x + 4, y + 4, textWidth + 16, 38);
      context.fillStyle = '#fff';
      context.fillText(label, x + 12, y + 32);
    }
  }

  function draw() {
    if (!ready || ready.floor !== active) return;
    const { floor, background, foreground, objects } = ready;
    canvas.width = floor.width * size;
    canvas.height = floor.height * size;
    context.imageSmoothingEnabled = false;
    context.fillStyle = '#25303d';
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (background) context.drawImage(background, 0, 0);
    for (const { object, image } of objects) {
      const { x, y, offsetX, offsetY, width, height } = object;
      context.drawImage(
        image,
        x * size + (offsetX ?? 0),
        y * size + (offsetY ?? 0),
        width ? width * size : image.naturalWidth,
        height ? height * size : image.naturalHeight,
      );
    }
    if (foreground) context.drawImage(foreground, 0, 0);
    if (!zones.checked) return;
    for (const zone of floor.zones) drawBounds(zone.bounds, color(zone.category));
    for (const bank of floor.banks) {
      drawBounds(bank.bounds, color('desk'), bank.id + ' · ' + bank.desks.length);
    }
    for (const {
      source: { x, y },
    } of floor.outbound) {
      drawBounds({ left: x, right: x, top: y, bottom: y }, '#ecbc53');
    }
  }

  async function show() {
    const floor = floors.find(({ id }) => id === picker.value);
    active = floor;
    details.textContent = 'Loading ' + floor.name + '…';
    try {
      const [background, foreground, objects] = await Promise.all([
        load(floor.background),
        load(floor.foreground),
        Promise.all(
          [...floor.objects]
            .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
            .map(async (object) => ({ object, image: await load(object.normal) })),
        ),
      ]);
      if (active !== floor) return;
      ready = { floor, background, foreground, objects };
      details.textContent =
        floor.name +
        ' · ' +
        floor.width +
        ' × ' +
        floor.height +
        ' tiles · ' +
        floor.zones.length +
        ' named zones';
      draw();
    } catch (failure) {
      if (active === floor) details.textContent = failure.message;
    }
  }

  picker.replaceChildren(...floors.map((floor) => new Option(floor.name, floor.id)));
  picker.addEventListener('change', show);
  zones.addEventListener('change', draw);
  full.addEventListener('change', () => canvas.classList.toggle('full', full.checked));
  canvas.addEventListener('click', (event) => {
    if (ready?.floor !== active) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - rect.left) * active.width) / rect.width);
    const y = Math.floor(((event.clientY - rect.top) * active.height) / rect.height);
    const portal = active.outbound.find((p) => p.source.x === x && p.source.y === y);
    const at = (b) => b && b.left <= x && x <= b.right && b.top <= y && y <= b.bottom;
    const matches = active.zones.filter((z) => at(z.bounds)).sort((a, b) => a.tiles - b.tiles);
    details.textContent = portal
      ? 'Portal to ' + portal.targetName
      : matches.length
        ? matches
            .map((z) => z.name + (z.capacity === null ? '' : ' · capacity ' + z.capacity))
            .join(' / ')
        : active.name + ' · tile ' + x + ', ' + y;
  });
  show();
})();
