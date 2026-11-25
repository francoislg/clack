const MAX_STEPS = 20;
const MAX_MILESTONES = 3;

const recentSteps = new Map<string, string[]>();
const recentMilestones = new Map<string, string[]>();

function pushCapped(buffers: Map<string, string[]>, channelId: string, value: string, max: number) {
  const values = buffers.get(channelId) ?? [];
  values.push(value);
  if (values.length > max) values.splice(0, values.length - max);
  buffers.set(channelId, values);
}

/** Records a tool-step label for the channel, keeping the last 20. */
export function recordCodeChannelStep(channelId: string, label: string): void {
  pushCapped(recentSteps, channelId, label, MAX_STEPS);
}

/** Records a `report_status` message for the channel, keeping the last 3. */
export function recordCodeChannelMilestone(channelId: string, message: string): void {
  pushCapped(recentMilestones, channelId, message, MAX_MILESTONES);
}

/** The channel's most recent tool-step labels, oldest first. */
export function recentCodeChannelSteps(channelId: string): string[] {
  return [...(recentSteps.get(channelId) ?? [])];
}

/** The channel's last `report_status` messages, oldest first. */
export function recentCodeChannelMilestones(channelId: string): string[] {
  return [...(recentMilestones.get(channelId) ?? [])];
}

/** Clears the channel's step labels and milestones. */
export function clearCodeChannelSteps(channelId: string): void {
  recentSteps.delete(channelId);
  recentMilestones.delete(channelId);
}
