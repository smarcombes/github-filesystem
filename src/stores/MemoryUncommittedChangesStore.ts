import type { WorkSessionData } from "../types";
import {
  StagedFileContent,
  UncommittedChangesScope,
  UncommittedChangesStore,
} from "./UncommittedChangesStore";

/**
 * Stores uncommitted changes in the memory of the current process.
 *
 * This is the default store, so GitHubFS works with no extra infrastructure.
 * Staged changes live as long as the store object does: they are gone when the
 * process exits, and they are not shared with other processes, serverless
 * invocations or machines. Use `UpstashUncommittedChangesStore` (or your own
 * implementation) when a session must survive that.
 */
export class MemoryUncommittedChangesStore implements UncommittedChangesStore {
  private sessions = new Map<string, WorkSessionData>();
  private files = new Map<string, StagedFileContent>();

  async getSession(namespace: string): Promise<WorkSessionData | null> {
    const session = this.sessions.get(namespace);
    if (!session) return null;

    return {
      id: session.id,
      createdAt: session.createdAt,
      modifiedFiles: [...session.modifiedFiles],
      deletedFiles: [...session.deletedFiles],
    };
  }

  async setSession(
    namespace: string,
    session: WorkSessionData
  ): Promise<void> {
    this.sessions.set(namespace, {
      id: session.id,
      createdAt: session.createdAt,
      modifiedFiles: [...session.modifiedFiles],
      deletedFiles: [...session.deletedFiles],
    });
  }

  async deleteSession(namespace: string): Promise<void> {
    this.sessions.delete(namespace);
  }

  async getFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<StagedFileContent | null> {
    const content = this.files.get(this.fileKey(scope, path));
    if (content === undefined) return null;
    return Buffer.isBuffer(content) ? Buffer.from(content) : content;
  }

  async setFile(
    scope: UncommittedChangesScope,
    path: string,
    content: StagedFileContent
  ): Promise<void> {
    this.files.set(
      this.fileKey(scope, path),
      Buffer.isBuffer(content) ? Buffer.from(content) : content
    );
  }

  async deleteFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<void> {
    this.files.delete(this.fileKey(scope, path));
  }

  async deleteFiles(
    scope: UncommittedChangesScope,
    paths: string[]
  ): Promise<void> {
    for (const path of paths) {
      this.files.delete(this.fileKey(scope, path));
    }
  }

  /**
   * Drop every session and staged file held by this store.
   */
  clear(): void {
    this.sessions.clear();
    this.files.clear();
  }

  private fileKey(scope: UncommittedChangesScope, path: string): string {
    return `${scope.namespace}/${scope.sessionId}/${path}`;
  }
}

let defaultStore: MemoryUncommittedChangesStore | undefined;

/**
 * The process-wide memory store used by GitHubFS when no `store` is configured.
 *
 * Every GitHubFS instance in the process shares it, so a session started by one
 * instance can be resumed by another one using the same namespace.
 */
export function getDefaultUncommittedChangesStore(): MemoryUncommittedChangesStore {
  if (!defaultStore) {
    defaultStore = new MemoryUncommittedChangesStore();
  }
  return defaultStore;
}
