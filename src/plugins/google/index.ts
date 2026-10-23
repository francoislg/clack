import type { ClackPlugin, ClackSdk } from "../../plugins-sdk/sdk.js";
import { CONFIG_PATH, loadConfig, parseConfig, sameConfig, type GoogleConfig } from "./config.js";
import { DOCS_FEATURE_KEY, GOOGLE_PROVIDER_KEY } from "./constants.js";
import { createReadDocTool, GOOGLE_DOC_URL_PATTERN, parseDocId } from "./docs/readDoc.js";
import { createSearchDriveTool } from "./docs/searchDrive.js";
import { GOOGLE_DICTIONARY } from "./i18n.js";
import { buildDocsFeature, buildGoogleProvider } from "./provider.js";

/** Lets users connect their Google account and read their Google Docs. */
export const googlePlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary(GOOGLE_DICTIONARY);
  const loaded = await loadConfig(sdk);
  watchConfig(sdk, loaded.ok ? loaded.config : null);
  if (!loaded.ok) {
    sdk.error(sdk.t("owner.load_failed", { error: loaded.error }));
    return;
  }
  const config = loaded.config;
  if (!config.enabled) return;
  if (config.workspaceDomain === "") {
    sdk.error(sdk.t("owner.empty_domain"));
    return;
  }
  const provider = sdk.registerConnectionProvider(buildGoogleProvider(config.workspaceDomain));
  if (!provider.ok) {
    reportRefused(sdk, "what.provider", provider.error);
    return;
  }
  if (!config.features.docs) return;
  const feature = sdk.registerConnectionFeature(buildDocsFeature(sdk.t("feature.docs")));
  if (!feature.ok) {
    reportRefused(sdk, "what.feature", feature.error);
    return;
  }
  const requires = { connection: { provider: GOOGLE_PROVIDER_KEY, feature: DOCS_FEATURE_KEY } };
  sdk.registerTool("member", createSearchDriveTool(sdk), sdk.t("label.search_drive"), { requires });
  sdk.registerTool("member", createReadDocTool(sdk), sdk.t("label.read_doc"), {
    requires: {
      connection: {
        ...requires.connection,
        shareInThread: { resourceArg: "doc", resourceId: parseDocId },
      },
    },
  });
  const refKind = sdk.registerRefKind({
    key: "google_doc",
    pattern: GOOGLE_DOC_URL_PATTERN,
    reader: "read_doc",
    mustOpen: true,
  });
  if (!refKind.ok) reportRefused(sdk, "what.ref_kind", refKind.error);
};

function reportRefused(
  sdk: ClackSdk,
  what: "what.provider" | "what.feature" | "what.ref_kind",
  error: string,
): void {
  sdk.error(sdk.t("owner.registration_refused", { what: sdk.t(what), error }));
}

function watchConfig(sdk: ClackSdk, loaded: GoogleConfig | null): void {
  sdk.watchFile(CONFIG_PATH, () => {
    onConfigChange(sdk, loaded).catch((error: unknown) => {
      sdk.error(
        sdk.t("owner.reload_failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    });
  });
}

async function onConfigChange(sdk: ClackSdk, loaded: GoogleConfig | null): Promise<void> {
  const raw = await sdk.readFile(CONFIG_PATH);
  if (raw === null) {
    sdk.logger.warn(
      "google plugin: config.json is missing or unreadable after a change; keeping the loaded config",
    );
    return;
  }
  const parsed = parseConfig(raw);
  if (!parsed.ok) {
    sdk.logger.warn(`google plugin: ignoring invalid config change: ${parsed.error}`);
    const sent = await sdk.dmOwner(sdk.t("owner.invalid_config", { error: parsed.error }));
    if (!sent.ok) {
      sdk.logger.warn(
        `google plugin: could not DM the owner about the invalid config: ${sent.error}`,
      );
    }
    return;
  }
  if (loaded === null || !sameConfig(loaded, parsed.config)) {
    sdk.requestSoftRestart("google plugin config changed");
  }
}
