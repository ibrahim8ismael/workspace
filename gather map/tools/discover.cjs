const { Game } = require('@gathertown/gather-game-client');

const spaceId = '7O8e3S08lvQGOW3N/helloworld';
const apiKey = process.env.GATHER_API_KEY;
const logLevels = { error: false, warn: false, log: false, debug: false, checkpoint: false };
const game = new Game(spaceId, async () => ({ apiKey }), undefined, undefined, undefined, { logLevels });
const timeout = setTimeout(() => {
  console.error('Gather SDK did not return map metadata within 25 seconds.');
  process.exit(1);
}, 25000);

async function discover() {
  game.connect();
  await game.waitForInit();
  const mapIds = game.getKnownPartialMaps().sort();
  console.log(JSON.stringify({ mapIds, completeMapIds: game.getKnownCompletedMaps().sort() }));
  await game.disconnect();
  clearTimeout(timeout);
}

discover().catch((error) => {
  clearTimeout(timeout);
  console.error('Gather SDK failed:', error?.name ?? 'Error');
  process.exit(1);
});
