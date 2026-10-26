export type Serialize = <T>(fn: () => Promise<T>) => Promise<T>;

/** A serializer that runs each task after the previous one settles, whether it failed or not. */
export function createWriteChain(): Serialize {
  let chain: Promise<void> = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
