/** A debounced trigger; `cancel()` drops a pending call. */
export type Debounced = (() => void) & { cancel: () => void };

/** Returns a function that runs `fn` once, `ms` after the last of a burst of calls. */
export function debounce(fn: () => void, ms: number): Debounced {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const trigger = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
  return Object.assign(trigger, {
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  });
}
