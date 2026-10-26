/**
 * Admin-only Home Tab handlers for connection feature permissions: the Manage permissions
 * button opens the modal, and its submission stores the changed values.
 */
import type { App, BlockAction, ViewSubmitAction } from "@slack/bolt";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { isAdmin } from "../../roles.js";
import { t } from "../../i18n/t.js";
import { getProvider, listFeatures } from "../../connections/registry.js";
import { permissionsForFeature } from "../../connections/permissions.js";
import { loadPermissionValues, savePermissionChanges } from "../../connections/permissionStore.js";
import { ACTION_CONNECTIONS_PERMISSIONS } from "../homeTab.js";
import {
  CALLBACK_CONNECTION_PERMISSIONS,
  buildPermissionsModal,
  parsePermissionsSubmission,
  permissionBlockId,
  readPermissionsMetadata,
  type FeatureSection,
  type PermissionRow,
} from "../connectionPermissionsModal.js";
import { publishHomeView } from "./homeTab.js";

export interface ConnectionPermissionsDeps {
  isAdmin: typeof isAdmin;
  getProvider: typeof getProvider;
  listFeatures: typeof listFeatures;
  permissionsForFeature: typeof permissionsForFeature;
  loadPermissionValues: typeof loadPermissionValues;
  savePermissionChanges: typeof savePermissionChanges;
  publishHomeView: (client: App["client"], userId: string) => Promise<void>;
}

export const defaultConnectionPermissionsDeps: ConnectionPermissionsDeps = {
  isAdmin,
  getProvider,
  listFeatures,
  permissionsForFeature,
  loadPermissionValues,
  savePermissionChanges,
  publishHomeView,
};

/** One section per feature; a permission shared by several features appears under the first. */
async function buildSections(
  providerKey: string,
  deps: ConnectionPermissionsDeps,
): Promise<{ sections: FeatureSection[]; rows: PermissionRow[] }> {
  const features = deps.listFeatures(providerKey);
  const stored = await deps.loadPermissionValues();
  const seen = new Set<string>();
  const sections: FeatureSection[] = [];
  const rows: PermissionRow[] = [];
  for (const feature of features) {
    const sectionRows: PermissionRow[] = [];
    for (const permission of deps.permissionsForFeature(feature.id)) {
      if (seen.has(permission.id)) continue;
      seen.add(permission.id);
      const row: PermissionRow = {
        permission,
        stored: stored[permission.id]?.value,
        featureLabels: features
          .filter((entry) => permission.featureIds.includes(entry.id))
          .map((entry) => entry.label),
      };
      sectionRows.push(row);
      rows.push(row);
    }
    sections.push({ label: feature.label, rows: sectionRows });
  }
  return { sections, rows };
}

function actionValue(body: BlockAction): string | null {
  const action = body.actions[0];
  return action && "value" in action && typeof action.value === "string" && action.value
    ? action.value
    : null;
}

export function registerConnectionPermissionHandlers(
  app: App,
  deps: ConnectionPermissionsDeps = defaultConnectionPermissionsDeps,
): void {
  app.action<BlockAction>(ACTION_CONNECTIONS_PERMISSIONS, async ({ ack, body, client }) => {
    await ack();
    try {
      const userId = body.user.id;
      const providerKey = actionValue(body);
      // The button only renders for admins; re-check so a crafted call can't open the modal.
      if (!(await deps.isAdmin(userId))) {
        logger.warn(`connections: ${userId} attempted to manage permissions without admin rights`);
        return;
      }
      const provider = providerKey ? deps.getProvider(providerKey) : undefined;
      if (!providerKey || !provider) return;
      const { sections } = await buildSections(providerKey, deps);
      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildPermissionsModal(providerKey, provider.spec.label, sections),
      });
    } catch (error) {
      logger.error(`Error opening the connection permissions modal: ${errorMessage(error)}`);
    }
  });

  app.view<ViewSubmitAction>(CALLBACK_CONNECTION_PERMISSIONS, async ({ ack, body, client }) => {
    let acked = false;
    let firstBlockId = "";
    const ackOnce = async (...args: Parameters<typeof ack>): Promise<void> => {
      acked = true;
      await ack(...args);
    };
    try {
      const userId = body.user.id;
      const failWith = (message: string) =>
        ackOnce({ response_action: "errors", errors: { [firstBlockId]: message } });
      const metadata = readPermissionsMetadata(body.view.private_metadata);
      if (!metadata) {
        logger.warn("connections: permissions modal submitted with unreadable metadata");
        await failWith(t("connections.permissions.save_failed"));
        return;
      }
      const { rows: freshRows } = await buildSections(metadata.provider, deps);
      // Diff against what the admin saw, so an untouched field never overwrites a concurrent edit.
      const rows = freshRows.map((row) => ({
        ...row,
        stored: metadata.opened[row.permission.id],
      }));
      firstBlockId = rows[0] ? permissionBlockId(rows[0].permission.id) : "";

      if (!(await deps.isAdmin(userId))) {
        logger.warn(`connections: ${userId} attempted to save permissions without admin rights`);
        await failWith(t("connections.permissions.not_admin"));
        return;
      }
      const parsed = parsePermissionsSubmission(body.view.state.values, rows);
      if (!parsed.ok) {
        await ackOnce({ response_action: "errors", errors: parsed.errors });
        return;
      }
      if (parsed.changes.length === 0) {
        await ackOnce();
        return;
      }
      if (!(await deps.savePermissionChanges(parsed.changes, userId))) {
        await failWith(t("connections.permissions.save_failed"));
        return;
      }
      await ackOnce();
      try {
        await deps.publishHomeView(client, userId);
      } catch (error) {
        logger.error(
          `Failed to refresh the Home view after saving permissions: ${errorMessage(error)}`,
        );
      }
    } catch (error) {
      logger.error(`Error saving connection permissions: ${errorMessage(error)}`);
      if (!acked) {
        await ackOnce({
          response_action: "errors",
          errors: { [firstBlockId]: t("connections.permissions.save_failed") },
        });
      }
    }
  });
}
