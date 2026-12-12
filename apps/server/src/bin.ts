import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "./server.js";

const dataDir = process.env.HAYZEN_DATA_DIR ?? join(homedir(), ".hayzen-dev");
const port = process.env.HAYZEN_PORT ? Number(process.env.HAYZEN_PORT) : 3793;
const token = process.env.HAYZEN_TOKEN || undefined;

const server = await createServer({
  dataDir,
  port,
  ...(token ? { token } : {}),
  companionAppDir: resolve(fileURLToPath(new URL(".", import.meta.url)), "../../web/dist"),
});

console.log(`Hayzen server listening on ${server.wsUrl}`);
console.log(`Dev token: ${server.token}`);
console.log(`Data dir: ${dataDir}`);

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await server.close();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
