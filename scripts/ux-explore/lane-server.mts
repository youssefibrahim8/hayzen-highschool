import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../../apps/server/src/server.ts";

// One isolated Hayzen server per lane: its own data dir, fixed port and token, and the lane's web origin allowed.
const lane = Number(process.env.LANE);
const dataDir = process.env.LANE_DATA;
const webDir = process.env.LANE_WEB;
if (!Number.isInteger(lane) || !dataDir || !webDir)
  throw new Error("LANE, LANE_DATA and LANE_WEB are required (use lane.sh).");

const server = await createServer({
  dataDir,
  port: 37900 + lane,
  token: `ux-lane-${lane}-token`,
  allowedOrigins: [`http://127.0.0.1:${5180 + lane}`, `http://localhost:${5180 + lane}`],
  companionAppDir: resolve(webDir),
});
console.log(
  `lane ${lane} server ${server.wsUrl} data ${dataDir} (repo ${fileURLToPath(new URL("../..", import.meta.url))})`,
);
const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
