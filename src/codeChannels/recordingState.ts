/** The session id a code channel's recording runs under, beside its front session. */
export function recordingSessionId(frontSessionId: string): string {
  return `${frontSessionId}:record`;
}

/** Channels with a recording running. */
const recording = new Set<string>();

/** Whether a recording is running in the channel. */
export function isRecording(channelId: string): boolean {
  return recording.has(channelId);
}

/** Marks a recording as running in the channel. */
export function markRecording(channelId: string): void {
  recording.add(channelId);
}

/** Clears the channel's running-recording mark. */
export function clearRecording(channelId: string): void {
  recording.delete(channelId);
}

/** A recording requested while the worker was busy, started when its run finishes. */
export interface PendingRecording {
  text?: string;
  requesterId: string;
}

const pending = new Map<string, PendingRecording>();

/** Stores the channel's pending recording, replacing any earlier one. */
export function setPendingRecording(channelId: string, next: PendingRecording): void {
  pending.set(channelId, next);
}

/** Returns and removes the channel's pending recording. */
export function takePendingRecording(channelId: string): PendingRecording | undefined {
  const found = pending.get(channelId);
  pending.delete(channelId);
  return found;
}

/** Whether the channel has a pending recording. */
export function hasPendingRecording(channelId: string): boolean {
  return pending.has(channelId);
}
