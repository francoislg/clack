import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { startSidecarProxy } from "./server.js";

startSidecarProxy({
  readFile: (path) => readFileSync(path, "utf8"),
  env: process.env,
  fetch,
  now: () => Date.now(),
  log: (line) => {
    console.error(line);
  },
  listen: (handler, port) => {
    const server = createServer(handler);
    server.once("error", (err) => {
      console.error(`Sidecar proxy could not listen on port ${port}: ${err.message}`);
      process.exit(1);
    });
    server.listen(port, "0.0.0.0", () => {
      console.log(`Sidecar proxy listening on port ${port}`);
    });
    process.once("SIGTERM", () => {
      server.close();
    });
  },
});
