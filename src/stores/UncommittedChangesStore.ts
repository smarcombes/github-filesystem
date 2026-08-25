import type { WorkSessionData } from "../types";

/**
 * Content of a file staged in a store.
 *
 * Text files are kept as strings, binary files as Buffers. A store must return
 * the same kind it was given.
 */
export type StagedFileContent = Buffer | string;

/**
 * Identifies the work session a staged file belongs to.
 */
export interface UncommittedChangesScope {
  /** Namespace of the GitHubFS instance (groups sessions per project/tenant) */
  namespace: string;
  /** Identifier of the work session */
  sessionId: string;
}

/**
 * Storage backend for changes that have not been committed to GitHub yet.
 *
 * GitHubFS only uses a store while in commit mode (between `startWork()` and
 * `commitWork()`/`cancelWork()`). Instant mode never touches the store.
 *
 * Implement this interface to plug in any backend (in-memory, Upstash KV,
 * Redis, Postgres, the local disk, ...). Two implementations ship with this
 * package: `MemoryUncommittedChangesStore` (the default) and
 * `UpstashUncommittedChangesStore`.
 */
export interface UncommittedChangesStore {
  /**
   * Return the session that can be resumed for `namespace`, or `null` when
   * there is none.
   */
  getSession(namespace: string): Promise<WorkSessionData | null>;

  /**
   * Persist the session metadata for `namespace`, replacing any previous one.
   */
  setSession(namespace: string, session: WorkSessionData): Promise<void>;

  /**
   * Forget the session metadata for `namespace`.
   */
  deleteSession(namespace: string): Promise<void>;

  /**
   * Return the staged content of `path`, or `null` when the file is not staged.
   */
  getFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<StagedFileContent | null>;

  /**
   * Stage `content` for `path`, replacing any previously staged content.
   */
  setFile(
    scope: UncommittedChangesScope,
    path: string,
    content: StagedFileContent
  ): Promise<void>;

  /**
   * Remove the staged content of `path`. Removing a file that is not staged is
   * not an error.
   */
  deleteFile(scope: UncommittedChangesScope, path: string): Promise<void>;

  /**
   * Optional batch version of `deleteFile`. When omitted, GitHubFS deletes the
   * files one by one.
   */
  deleteFiles?(
    scope: UncommittedChangesScope,
    paths: string[]
  ): Promise<void>;
}

/**
 * Encode file content as a string, keeping track of whether it was text or
 * binary. Useful when writing a store on top of a string-only backend.
 */
export function encodeStagedFileContent(content: StagedFileContent): string {
  return Buffer.isBuffer(content)
    ? `base64:${content.toString("base64")}`
    : `text:${content}`;
}

/**
 * Reverse of {@link encodeStagedFileContent}. Unprefixed values are treated as
 * text.
 */
export function decodeStagedFileContent(value: string): StagedFileContent {
  if (value.startsWith("base64:")) {
    return Buffer.from(value.substring(7), "base64");
  }
  if (value.startsWith("text:")) {
    return value.substring(5);
  }
  return value;
}
