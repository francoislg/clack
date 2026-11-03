import { createServer } from "node:http";
import { readRelayEnv, type RelayEnv } from "./env.js";
import { createPages } from "./pages.js";
import { createRouter } from "./router.js";
import { createRelayServerHandler } from "./server.js";
import { createRelayStore } from "./store.js";

let env: RelayEnv;
try {
  env = readRelayEnv(process.env);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const router = createRouter({
  secretSha256: env.OAUTH_RELAY_SECRET_SHA256,
  store: createRelayStore({ now: Date.now }),
  pages: createPages({
    teamId: env.OAUTH_RELAY_SLACK_TEAM_ID,
    appId: env.OAUTH_RELAY_SLACK_APP_ID,
  }),
  log: (line) => {
    console.log(line);
  },
});

const server = createServer(
  createRelayServerHandler(router, {
    log: (line) => {
      console.log(line);
    },
  }),
);
server.once("error", (err) => {
  console.error(`OAuth relay could not listen on port ${env.PORT}: ${err.message}`);
  process.exit(1);
});
server.listen(env.PORT, "0.0.0.0", () => {
  console.log(`OAuth relay listening on port ${env.PORT}`);
});
process.once("SIGTERM", () => {
  server.close();
});
