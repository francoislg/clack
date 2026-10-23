const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;

/** Whether `value` is a Slack user id (`U…` or `W…`), not a synthetic actor such as "thread-reply". */
export function isSlackUserId(value: string): boolean {
  return SLACK_USER_ID.test(value);
}
