import { isConnectionUsable } from "./gate.js";
import { getFeature } from "./registry.js";
import { getConnection } from "./store.js";

/** Whether `userId`'s grant still makes the feature usable; an unregistered feature is not. */
export async function isFeatureUsable(featureId: string, userId: string): Promise<boolean> {
  const feature = getFeature(featureId);
  if (!feature) return false;
  const grant = await getConnection(userId, feature.provider);
  return isConnectionUsable(grant, { id: featureId, scopes: feature.scopes });
}
