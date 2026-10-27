/** The core tool owner; it has no implicit plugin topic. */
const CORE_OWNER = "clack";

/**
 * The topics a turn loads: `topics`, followed (deduped) by each plugin's implicit topic
 * (named after the plugin) for every `<plugin>:<key>` topic whose plugin is loaded, and by
 * `pluginActor`'s topic when the turn runs as a loaded plugin. `clack` is never added.
 */
export function withPluginTopics(
  topics: readonly string[],
  pluginNames: ReadonlySet<string>,
  pluginActor?: string,
): string[] {
  const result = [...topics];
  const seen = new Set(topics);
  const add = (plugin: string) => {
    if (plugin === CORE_OWNER || !pluginNames.has(plugin) || seen.has(plugin)) return;
    seen.add(plugin);
    result.push(plugin);
  };
  for (const topic of topics) {
    const separator = topic.indexOf(":");
    if (separator > 0) add(topic.slice(0, separator));
  }
  if (pluginActor) add(pluginActor);
  return result;
}
