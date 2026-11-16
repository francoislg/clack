/**
 * Regex sources (strings, not RegExp objects) for the pieces of Slack mrkdwn markup, so every
 * parser composes the same rules with its own anchors, flags and alternations.
 */

/** A user id inside a `<@…>` mention: `U` or `W` followed by uppercase letters and digits. */
export const USER_ID_SOURCE = "[UW][A-Z0-9]+";

/** A conversation id inside a `<#…>` mention: `C`, `G` or `D` followed by uppercase letters and digits. */
export const CHANNEL_ID_SOURCE = "[CGD][A-Z0-9]+";

/** The optional `|name` suffix of a mention, not captured. */
export const MENTION_SUFFIX_SOURCE = "(?:\\|[^>]*)?";

/** `<@U…>` / `<@U…|name>`, capturing the user id. */
export const USER_MENTION_SOURCE = `<@(${USER_ID_SOURCE})${MENTION_SUFFIX_SOURCE}>`;

/** `<#C…>` / `<#C…|name>`, capturing the conversation id. */
export const CHANNEL_MENTION_SOURCE = `<#(${CHANNEL_ID_SOURCE})${MENTION_SUFFIX_SOURCE}>`;

/** `<url>` / `<url|label>` for an http(s) URL, capturing the URL and, when present, the label. */
export const LINK_MARKUP_SOURCE = "<(https?:\\/\\/[^|>\\s]+)(?:\\|([^>]*))?>";
