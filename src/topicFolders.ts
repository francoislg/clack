/**
 * A topic named after a tool group (`<owner>:<key>`, e.g. `clack:history`) cannot use its
 * name as a folder name: `:` is invalid in Windows paths. On disk, a topic's folder under
 * `{role}/topics/` spells the `:` as `+` (`clack+history`). Group names reject both `:` and
 * `+`, so the mapping is reversible.
 */
const TOPIC_NAME_SEPARATOR = ":";
const TOPIC_FOLDER_SEPARATOR = "+";

export function topicFolderName(topic: string): string {
  return topic.replaceAll(TOPIC_NAME_SEPARATOR, TOPIC_FOLDER_SEPARATOR);
}

export function topicNameFromFolder(folder: string): string {
  return folder.replaceAll(TOPIC_FOLDER_SEPARATOR, TOPIC_NAME_SEPARATOR);
}

/** `topic`'s files' path prefix relative to a role directory: `topics/<folder>/`. */
export function topicPathPrefix(topic: string): string {
  return `topics/${topicFolderName(topic)}/`;
}
