import { scrub } from "./secretRedaction.js";

export interface ScrubbingLineLogger {
  /** Buffers a chunk and logs every line it completes. */
  write: (chunk: string) => void;
  /** Logs the buffered partial line, if any. Call once the stream has ended. */
  flush: () => void;
}

/**
 * Line-buffering logger for a streamed text source (a child process's stderr): chunks are
 * assembled into complete lines and each line is scrubbed before it reaches `log`, so a
 * credential split across two chunks is still redacted. Blank lines are not logged.
 */
export function createScrubbingLineLogger(log: (line: string) => void): ScrubbingLineLogger {
  let pending = "";

  function emit(line: string): void {
    const trimmed = line.trimEnd();
    if (trimmed) log(scrub(trimmed));
  }

  return {
    write(chunk: string): void {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) emit(line);
    },
    flush(): void {
      const rest = pending;
      pending = "";
      emit(rest);
    },
  };
}
