/** Slack `<!date>` token rendering a date and time in the viewer's timezone. */
export function slackDate(d: Date): string {
  return `<!date^${Math.floor(d.getTime() / 1000)}^{date_short_pretty} at {time}|${d.toISOString()}>`;
}

/** Slack `<!date>` token rendering only the time in the viewer's timezone. */
export function slackTime(d: Date): string {
  return `<!date^${Math.floor(d.getTime() / 1000)}^{time}|${d.toISOString()}>`;
}
