/**
 * Admin-only Home Tab handlers for connection feature permissions: the Manage permissions
 * button opens the modal, each feature's Show / Hide button swaps which feature's inputs the
 * modal shows (carrying edits of hidden features in its metadata), and the submission stores
 * the changed values.
 */
import type { App, BlockAction, ViewOutput, ViewSubmitAction } from "@slack/bolt";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { slackErrorCode } from "../../slackErrors.js";
import { isAdmin } from "../../roles.js";
import { t } from "../../i18n/t.js";
import { getProvider, listFeatures } from "../../connections/registry.js";
import {
  childId,
  permissionsForChild,
  permissionsForFeature,
  toStoredPermissionValues,
  type RegisteredPermission,
} from "../../connections/permissions.js";
import { getFeatureChildren } from "../../connections/featureChildren.js";
import { loadPermissionValues, savePermissionChanges } from "../../connections/permissionStore.js";
import { ACTION_CONNECTIONS_PERMISSIONS } from "../homeTab.js";
import {
  ACTION_CONNECTION_PERMISSIONS_TOGGLE,
  CALLBACK_CONNECTION_PERMISSIONS,
  buildPermissionsModal,
  mergeSubmitted,
  parsePermissionsSubmission,
  readPermissionsMetadata,
  type FeatureSection,
  type PermissionRow,
  type PermissionsMetadata,
} from "../connectionPermissionsModal.js";
import { publishHomeView } from "./homeTab.js";

export interface ConnectionPermissionsDeps {
  isAdmin: typeof isAdmin;
  getProvider: typeof getProvider;
  listFeatures: typeof listFeatures;
  permissionsForFeature: typeof permissionsForFeature;
  getFeatureChildren: typeof getFeatureChildren;
  permissionsForChild: typeof permissionsForChild;
  loadPermissionValues: typeof loadPermissionValues;
  savePermissionChanges: typeof savePermissionChanges;
  publishHomeView: (client: App["client"], userId: string) => Promise<void>;
}

export const defaultConnectionPermissionsDeps: ConnectionPermissionsDeps = {
  isAdmin,
  getProvider,
  listFeatures,
  permissionsForFeature,
  getFeatureChildren,
  permissionsForChild,
  loadPermissionValues,
  savePermissionChanges,
  publishHomeView,
};

/**
 * One section per feature, followed by one per discovered child, each holding its permissions.
 */
async function buildSections(
  providerKey: string,
  deps: ConnectionPermissionsDeps,
): Promise<FeatureSection[]> {
  const features = deps.listFeatures(providerKey);
  const stored = await deps.loadPermissionValues();
  const storedValues = toStoredPermissionValues(stored);
  const toRows = (permissions: RegisteredPermission[]): PermissionRow[] =>
    permissions.map((permission) => ({ permission, stored: stored[permission.id]?.value }));
  const childrenByFeature = await Promise.all(
    features.map((feature) =>
      feature.children === undefined ? [] : deps.getFeatureChildren(feature.id),
    ),
  );
  return features.flatMap((feature, index): FeatureSection[] => [
    { id: feature.id, label: feature.label, rows: toRows(deps.permissionsForFeature(feature.id)) },
    ...(childrenByFeature[index] ?? []).map((child) => ({
      id: childId(feature.id, child.key),
      label: child.label,
      parent: { label: feature.label },
      rows: toRows(deps.permissionsForChild(feature.id, child.key, storedValues)),
    })),
  ]);
}

/**
 * The sections with each row's stored value replaced by the one the modal opened with, so an
 * untouched field never overwrites a concurrent edit.
 */
function asOpened(
  sections: FeatureSection[],
  opened: PermissionsMetadata["opened"],
): FeatureSection[] {
  return sections.map((section) => ({
    ...section,
    rows: section.rows.map((row) => ({ ...row, stored: opened[row.permission.id] })),
  }));
}

/**
 * The provider's sections as the admin opened them, and each permission's submitted value:
 * the shown feature's inputs over the pending edits of hidden features.
 */
async function resolveSubmitted(
  metadata: PermissionsMetadata,
  values: ViewOutput["state"]["values"],
  deps: ConnectionPermissionsDeps,
): Promise<{ sections: FeatureSection[]; submitted: PermissionsMetadata["pending"] }> {
  const sections = asOpened(await buildSections(metadata.provider, deps), metadata.opened);
  const submitted = mergeSubmitted(
    metadata.pending,
    values,
    sections.flatMap((section) => section.rows),
  );
  return { sections, submitted };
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
      const sections = await buildSections(providerKey, deps);
      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildPermissionsModal(providerKey, provider.spec.label, sections, {
          open: null,
          pending: {},
        }),
      });
    } catch (error) {
      logger.error(`Error opening the connection permissions modal: ${errorMessage(error)}`);
    }
  });

  app.action<BlockAction>(ACTION_CONNECTION_PERMISSIONS_TOGGLE, async ({ ack, body, client }) => {
    await ack();
    try {
      const featureId = actionValue(body);
      const view = body.view;
      if (!featureId || !view) return;
      const metadata = readPermissionsMetadata(view.private_metadata);
      if (!metadata) {
        logger.warn("connections: permissions modal toggled with unreadable metadata");
        return;
      }
      const provider = deps.getProvider(metadata.provider);
      if (!provider) return;
      const { sections, submitted: pending } = await resolveSubmitted(
        metadata,
        view.state.values,
        deps,
      );
      const open = featureId === metadata.open ? null : featureId;
      await client.views.update({
        view_id: view.id,
        hash: view.hash,
        view: buildPermissionsModal(metadata.provider, provider.spec.label, sections, {
          open,
          pending,
        }),
      });
    } catch (error) {
      if (error instanceof Error && slackErrorCode(error) === "hash_conflict") {
        logger.debug(
          "connections: a newer update of the permissions modal won; dropped this toggle",
        );
        return;
      }
      logger.error(
        `Error toggling a feature in the connection permissions modal: ${errorMessage(error)}`,
      );
    }
  });

  app.view<ViewSubmitAction>(CALLBACK_CONNECTION_PERMISSIONS, async ({ ack, body, client }) => {
    let acked = false;
    const ackOnce = async (...args: Parameters<typeof ack>): Promise<void> => {
      acked = true;
      await ack(...args);
    };
    // Slack shows a submission error only on a block of the submitted view.
    const errorBlockId = body.view.blocks.find((block) => block.type === "input")?.block_id;
    const failWith = async (message: string): Promise<void> => {
      if (errorBlockId) {
        await ackOnce({ response_action: "errors", errors: { [errorBlockId]: message } });
        return;
      }
      logger.warn(
        `connections: permissions modal closed without showing "${message}": it shows no input`,
      );
      await ackOnce();
    };
    try {
      const userId = body.user.id;
      const metadata = readPermissionsMetadata(body.view.private_metadata);
      if (!metadata) {
        logger.warn("connections: permissions modal submitted with unreadable metadata");
        await failWith(t("connections.permissions.save_failed"));
        return;
      }
      if (!(await deps.isAdmin(userId))) {
        logger.warn(`connections: ${userId} attempted to save permissions without admin rights`);
        await failWith(t("connections.permissions.not_admin"));
        return;
      }
      // Diff against what the admin saw, so an untouched field never overwrites a concurrent edit.
      const { sections, submitted } = await resolveSubmitted(
        metadata,
        body.view.state.values,
        deps,
      );
      const parsed = parsePermissionsSubmission(submitted, sections, {
        open: metadata.open,
        firstInputBlockId: errorBlockId,
      });
      if (!parsed.ok) {
        if (errorBlockId === undefined) {
          logger.warn(
            "connections: a hidden feature's permission value is invalid and the modal shows no input to report it on",
          );
          await ackOnce();
          return;
        }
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
      if (!acked) await failWith(t("connections.permissions.save_failed"));
    }
  });
}
