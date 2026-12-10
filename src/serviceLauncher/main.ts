import { logger } from "../logger.js";
import { readLauncherConfig } from "./config.js";
import { createLauncherServer } from "./server.js";

const config = readLauncherConfig(process.env);
const server = createLauncherServer(config);

server.once("error", (err) => {
  logger.error(`Service launcher could not listen on port ${config.port}: ${err.message}`);
  process.exit(1);
});

server.listen(config.port, "0.0.0.0", () => {
  logger.info(
    `Service launcher listening on port ${config.port} (${config.imageAllowlist.length} allowlisted images, budget ${config.budgetMb} MB, loopback publishing ${config.allowLoopbackPublish ? "on" : "off"})`,
  );
});

process.once("SIGTERM", () => {
  server.close();
});
