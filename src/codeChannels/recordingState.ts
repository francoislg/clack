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

const pendingFocus = new Map<string, string>();

/** Stores what the channel's next automatic test run checks, replacing any earlier focus. */
export function setPendingFocus(channelId: string, text: string): void {
  pendingFocus.set(channelId, text);
}

/** Returns and removes the channel's pending focus. */
export function takePendingFocus(channelId: string): string | undefined {
  const found = pendingFocus.get(channelId);
  pendingFocus.delete(channelId);
  return found;
}

/** Removes the channel's pending focus. */
export function clearPendingFocus(channelId: string): void {
  pendingFocus.delete(channelId);
}
