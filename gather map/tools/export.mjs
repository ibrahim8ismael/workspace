import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const SPACE_ID = '7O8e3S08lvQGOW3N\\helloworld';
const [mapId, existingJson] = process.argv.slice(2);

async function readApiKey() {
  const environmentKey = process.env.GATHER_API_KEY?.trim();
  if (environmentKey) return environmentKey;

  const keyPath = resolve(import.meta.dirname, 'api-key');
  const metadata = await stat(keyPath).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!metadata) throw new Error('Set GATHER_API_KEY or save the key to the private api-key file.');
  if (!metadata.isFile() || (metadata.mode & 0o077) !== 0) {
    throw new Error('The api-key file must be a regular file with permissions 600.');
  }
  const key = (await readFile(keyPath, 'utf8')).trim();
  if (!key || /\s/.test(key)) throw new Error('The api-key file must contain only the Gather API key.');
  return key;
}

async function readMap() {
  if (existingJson) {
    return JSON.parse(await readFile(existingJson, 'utf8'));
  }

  const apiKey = await readApiKey();

  const endpoint = new URL(
    `https://api.gather.town/api/v2/spaces/${encodeURIComponent(SPACE_ID)}/maps/${encodeURIComponent(mapId)}`,
  );
  endpoint.searchParams.set('useV2Map', 'true');
  const response = await fetch(endpoint, {
    headers: { apiKey },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Gather returned HTTP ${response.status}. Check the map ID and the key's access.`);
  }
  return response.json();
}

function assetInventory(map) {
  const assets = new Map();
  function add(reference, usage) {
    if (typeof reference !== 'string' || !reference.trim()) return;
    if (!assets.has(reference)) assets.set(reference, []);
    assets.get(reference).push(usage);
  }

  add(map.backgroundImagePath, 'background');
  add(map.foregroundImagePath, 'foreground');
  for (const [id, object] of Object.entries(map.objects ?? {})) {
    if (!object || typeof object !== 'object') continue;
    add(object.normal, `objects.${id}.normal`);
    add(object.highlighted, `objects.${id}.highlighted`);
    add(object.spritesheet?.spritesheetUrl, `objects.${id}.spritesheet`);
    add(object.sound?.src, `objects.${id}.sound`);
  }

  return Array.from(assets, ([reference, usages]) => ({
    reference: reference.split(/[?#]/, 1)[0],
    usages,
    reuseRights: 'unverified',
  }));
}

try {
  if (!mapId?.trim()) throw new Error('Usage: node export.mjs MAP_ID [existing-map.json]');
  const map = await readMap();
  if (!map || typeof map !== 'object' || Array.isArray(map) ||
      !('backgroundImagePath' in map || 'dimensions' in map || 'objects' in map)) {
    throw new Error('The response does not match the expected Gather map document.');
  }

  const assets = assetInventory(map);
  const outputDir = process.env.GATHER_OUTPUT_DIR
    ? resolve(process.env.GATHER_OUTPUT_DIR)
    : resolve(dirname(import.meta.dirname), 'fresh-export', encodeURIComponent(mapId));
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const inventory = { space: 'helloworld', mapId, fields: Object.keys(map).sort(), assets };
  await writeFile(resolve(outputDir, 'map.json'), JSON.stringify(map, null, 2) + '\n', { mode: 0o600 });
  await writeFile(resolve(outputDir, 'asset-inventory.json'), JSON.stringify(inventory, null, 2) + '\n', { mode: 0o600 });
  console.log(`Saved map.json and asset-inventory.json in ${outputDir} (${assets.length} asset references).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
