import { Octokit } from "@octokit/rest";
import {
  GitHubFSConfig,
  FSMode,
  WorkSession,
  WorkSessionData,
  MkdirOptions,
  DirEntry,
  Stats,
  WriteFileOptions,
  ReadFileOptions,
  ReaddirOptions,
  RmOptions,
  Dirent,
} from "./types";
import * as stores from "./stores";
import { getDefaultUncommittedChangesStore } from "./stores/MemoryUncommittedChangesStore";
import {
  StagedFileContent,
  UncommittedChangesScope,
  UncommittedChangesStore,
} from "./stores/UncommittedChangesStore";

/** An entry of a tree sent to the GitHub git data API */
type TreeEntry = {
  path: string;
  mode: "100644" | "100755" | "040000" | "160000" | "120000";
  type: "blob" | "tree" | "commit";
  sha?: string;
  content?: string;
};

/**
 * GitHubFS - Interact with GitHub repositories like a file system
 *
 * Supports two modes:
 * - Instant mode: Write directly to GitHub on each operation
 * - Commit mode: Stage changes in an UncommittedChangesStore and commit later
 */
export class GitHubFS {
  private octokit: Octokit;
  private store: UncommittedChangesStore;
  private owner: string;
  private repoName: string;
  private branch: string;
  private namespace: string;
  private mode: FSMode = FSMode.INSTANT;
  private currentSession: WorkSession | null = null;

  constructor(config: GitHubFSConfig) {
    // Parse repo name
    const [owner, repo] = config.repo.split("/");
    if (!owner || !repo) {
      throw new Error('Invalid repo format. Expected "owner/repo"');
    }

    this.owner = owner;
    this.repoName = repo;
    this.branch = config.branch || "main";
    this.namespace = config.namespace || "default";

    // Initialize GitHub client with the configured token, or the environment one
    const githubToken = config.token || process.env.GITHUB_TOKEN;
    if (!githubToken) {
      throw new Error(
        "A GitHub token is required. Pass it as `token` or set the GITHUB_TOKEN environment variable."
      );
    }

    this.octokit = new Octokit({
      auth: githubToken,
      ...(config.fetch ? { request: { fetch: config.fetch } } : {}),
    });

    // Stage uncommitted changes in memory unless another store is provided
    this.store = config.store || getDefaultUncommittedChangesStore();
  }

  /**
   * Get the current mode
   */
  getMode(): FSMode {
    return this.mode;
  }

  /**
   * Get the store used to stage uncommitted changes
   */
  getStore(): UncommittedChangesStore {
    return this.store;
  }

  /**
   * Get the current work session ID (if in commit mode)
   */
  getCurrentSessionId(): string | null {
    return this.currentSession?.id || null;
  }

  // ==================== MODE MANAGEMENT ====================

  /**
   * Start a work session (commit mode)
   * All file operations will be staged in the store until commitWork() is called
   */
  async startWork(): Promise<string> {
    if (this.mode === FSMode.COMMIT) {
      throw new Error("Already in commit mode. Call commitWork() or cancelWork() first.");
    }

    const sessionId = this.generateSessionId();
    this.currentSession = {
      id: sessionId,
      createdAt: Date.now(),
      modifiedFiles: new Set(),
      deletedFiles: new Set(),
    };

    this.mode = FSMode.COMMIT;

    // Save session metadata to the store
    await this.saveSessionMetadata();

    return sessionId;
  }

  /**
   * Resume the last work session for this namespace
   * Returns the session ID if found, null otherwise
   */
  async resumeWork(): Promise<string | null> {
    if (this.mode === FSMode.COMMIT) {
      throw new Error("Already in commit mode. Call commitWork() or cancelWork() first.");
    }

    // Get the last session metadata
    const data = await this.store.getSession(this.namespace);

    if (!data) {
      return null;
    }

    // Restore the session
    this.currentSession = {
      id: data.id,
      createdAt: data.createdAt,
      modifiedFiles: new Set(data.modifiedFiles),
      deletedFiles: new Set(data.deletedFiles),
    };

    this.mode = FSMode.COMMIT;

    return data.id;
  }

  /**
   * Commit all staged changes to GitHub
   */
  async commitWork(message: string): Promise<void> {
    if (this.mode !== FSMode.COMMIT || !this.currentSession) {
      throw new Error("Not in commit mode. Call startWork() first.");
    }

    const session = this.currentSession;

    // Get the current commit SHA
    const { data: refData } = await this.octokit.git.getRef({
      owner: this.owner,
      repo: this.repoName,
      ref: `heads/${this.branch}`,
    });
    const currentCommitSha = refData.object.sha;

    // Get the current tree
    const { data: currentCommit } = await this.octokit.git.getCommit({
      owner: this.owner,
      repo: this.repoName,
      commit_sha: currentCommitSha,
    });
    const baseTreeSha = currentCommit.tree.sha;

    // Build the tree with all changes
    const tree: TreeEntry[] = [];

    // If we have deletions, we need to rebuild the entire tree without base_tree
    // because the GitHub API doesn't support deleting files when using base_tree
    if (session.deletedFiles.size > 0) {
      // Get the full tree from the base
      const { data: baseTree } = await this.octokit.git.getTree({
        owner: this.owner,
        repo: this.repoName,
        tree_sha: baseTreeSha,
        recursive: "true",
      });

      // Add all existing files except deleted ones
      for (const item of baseTree.tree) {
        if (item.type === "blob" && item.path && item.sha) {
          // Skip deleted files
          if (session.deletedFiles.has(item.path)) {
            continue;
          }
          // Skip modified files (we'll add them with new content below)
          if (session.modifiedFiles.has(item.path)) {
            continue;
          }
          // Keep this file
          tree.push({
            path: item.path,
            mode: item.mode as "100644" | "100755" | "040000" | "160000" | "120000",
            type: "blob",
            sha: item.sha,
          });
        }
      }

      // Add modified files with their new content
      for (const filePath of session.modifiedFiles) {
        const entry = await this.buildTreeEntry(filePath);
        if (entry) {
          tree.push(entry);
        }
      }

      // Create tree without base_tree since we're including everything
      const { data: newTree } = await this.octokit.git.createTree({
        owner: this.owner,
        repo: this.repoName,
        tree,
      });

      // Create a new commit
      const { data: newCommit } = await this.octokit.git.createCommit({
        owner: this.owner,
        repo: this.repoName,
        message,
        tree: newTree.sha,
        parents: [currentCommitSha],
      });

      // Update the reference
      await this.octokit.git.updateRef({
        owner: this.owner,
        repo: this.repoName,
        ref: `heads/${this.branch}`,
        sha: newCommit.sha,
      });
    } else {
      // No deletions, we can use base_tree for efficiency
      // Add modified files
      for (const filePath of session.modifiedFiles) {
        const entry = await this.buildTreeEntry(filePath);
        if (entry) {
          tree.push(entry);
        }
      }

      // Create a new tree with base_tree
      const { data: newTree } = await this.octokit.git.createTree({
        owner: this.owner,
        repo: this.repoName,
        base_tree: baseTreeSha,
        tree,
      });

      // Create a new commit
      const { data: newCommit } = await this.octokit.git.createCommit({
        owner: this.owner,
        repo: this.repoName,
        message,
        tree: newTree.sha,
        parents: [currentCommitSha],
      });

      // Update the reference
      await this.octokit.git.updateRef({
        owner: this.owner,
        repo: this.repoName,
        ref: `heads/${this.branch}`,
        sha: newCommit.sha,
      });
    }

    // Clean up the store
    await this.clearWorkSession();

    // Reset mode
    this.mode = FSMode.INSTANT;
    this.currentSession = null;
  }

  /**
   * Cancel the current work session without committing
   */
  async cancelWork(): Promise<void> {
    if (this.mode !== FSMode.COMMIT || !this.currentSession) {
      throw new Error("Not in commit mode. Call startWork() first.");
    }

    // Clean up the store
    await this.clearWorkSession();

    // Reset mode
    this.mode = FSMode.INSTANT;
    this.currentSession = null;
  }

  // ==================== FILE OPERATIONS ====================

  /**
   * Write a file
   */
  async writeFile(path: string, content: Buffer | string): Promise<void> {
    const normalizedPath = this.normalizePath(path);

    if (this.mode === FSMode.INSTANT) {
      await this.writeToGitHub(normalizedPath, content);
    } else {
      await this.writeToStore(normalizedPath, content);
      this.currentSession!.modifiedFiles.add(normalizedPath);
      this.currentSession!.deletedFiles.delete(normalizedPath);
      await this.saveSessionMetadata();
    }
  }

  /**
   * Read a file
   */
  async readFile(path: string): Promise<Buffer> {
    const normalizedPath = this.normalizePath(path);

    if (this.mode === FSMode.COMMIT && this.currentSession) {
      // Check if file was deleted in this session
      if (this.currentSession.deletedFiles.has(normalizedPath)) {
        throw new Error(`File not found: ${normalizedPath}`);
      }

      // Try to read the staged version first
      const staged = await this.readFromStore(normalizedPath);
      if (staged !== null) {
        return Buffer.isBuffer(staged)
          ? staged
          : Buffer.from(staged, "utf-8");
      }
    }

    // Read from GitHub
    return await this.readFromGitHub(normalizedPath);
  }

  /**
   * Read directory contents
   */
  async readdir(path: string): Promise<DirEntry[]> {
    const normalizedPath = this.normalizePath(path);

    // Get contents from GitHub
    const { data } = await this.octokit.repos.getContent({
      owner: this.owner,
      repo: this.repoName,
      path: normalizedPath,
      ref: this.branch,
    });

    if (!Array.isArray(data)) {
      throw new Error(`Path is not a directory: ${normalizedPath}`);
    }

    const entries: DirEntry[] = data.map((item) => ({
      name: item.name,
      type: item.type === "dir" ? "dir" : "file",
      path: item.path,
      sha: item.sha,
      size: item.size,
    }));

    // If in commit mode, apply session changes
    if (this.mode === FSMode.COMMIT && this.currentSession) {
      // Filter out deleted files
      const filtered = entries.filter(
        (entry) => !this.currentSession!.deletedFiles.has(entry.path)
      );

      // Add modified files that are in this directory
      for (const filePath of this.currentSession.modifiedFiles) {
        const fileDir = filePath.substring(0, filePath.lastIndexOf("/"));
        if (fileDir === normalizedPath || (normalizedPath === "" && !filePath.includes("/"))) {
          const fileName = filePath.substring(filePath.lastIndexOf("/") + 1);
          // Check if file already exists in the list
          if (!filtered.some((e) => e.name === fileName)) {
            filtered.push({
              name: fileName,
              type: "file",
              path: filePath,
            });
          }
        }
      }

      return filtered;
    }

    return entries;
  }

  /**
   * Create a directory
   * Note: GitHub doesn't have empty directories, so we create a .gitkeep file
   */
  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    const normalizedPath = this.normalizePath(path);
    const gitkeepPath = normalizedPath ? `${normalizedPath}/.gitkeep` : ".gitkeep";

    if (options?.recursive) {
      // For recursive, we just create the .gitkeep file
      // GitHub will automatically create parent directories
      await this.writeFile(gitkeepPath, "");
    } else {
      // For non-recursive, check if parent exists
      if (normalizedPath.includes("/")) {
        const parentPath = normalizedPath.substring(0, normalizedPath.lastIndexOf("/"));
        try {
          await this.readdir(parentPath);
        } catch (error) {
          throw new Error(`Parent directory does not exist: ${parentPath}`);
        }
      }
      await this.writeFile(gitkeepPath, "");
    }
  }

  /**
   * Delete a file
   */
  async deleteFile(path: string): Promise<void> {
    const normalizedPath = this.normalizePath(path);

    if (this.mode === FSMode.INSTANT) {
      await this.deleteFromGitHub(normalizedPath);
    } else {
      this.currentSession!.deletedFiles.add(normalizedPath);
      this.currentSession!.modifiedFiles.delete(normalizedPath);
      // Remove the staged content if there was any
      await this.deleteFromStore(normalizedPath);
      await this.saveSessionMetadata();
    }
  }

  // ==================== NODE.JS FS COMPATIBLE API ====================

  /**
   * Get file/directory stats (fs.promises.stat compatible)
   */
  async stat(path: string): Promise<Stats> {
    const normalizedPath = this.normalizePath(path);

    try {
      // Try to read as file first
      const content = await this.readFile(normalizedPath);
      return this.createStats(content.length, false);
    } catch (error) {
      // Try as directory
      try {
        await this.readdir(normalizedPath);
        return this.createStats(0, true);
      } catch (dirError) {
        throw new Error(`ENOENT: no such file or directory, stat '${path}'`);
      }
    }
  }

  /**
   * Get file/directory stats (alias for stat, fs.promises.lstat compatible)
   */
  async lstat(path: string): Promise<Stats> {
    return this.stat(path);
  }

  /**
   * Check if file exists and is accessible (fs.promises.access compatible)
   */
  async access(path: string, mode?: number): Promise<void> {
    try {
      await this.stat(path);
    } catch (error) {
      throw new Error(`ENOENT: no such file or directory, access '${path}'`);
    }
  }

  /**
   * Check if file/directory exists (deprecated in Node.js but commonly used)
   */
  async exists(path: string): Promise<boolean> {
    try {
      await this.stat(path);
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Remove file or directory (fs.promises.rm compatible)
   */
  async rm(path: string, options?: RmOptions): Promise<void> {
    const normalizedPath = this.normalizePath(path);
    const force = options?.force ?? false;

    try {
      // Check if it's a directory
      const entries = await this.readdir(normalizedPath);
      
      if (!options?.recursive && entries.length > 0) {
        throw new Error(`ENOTEMPTY: directory not empty, rm '${path}'`);
      }

      // Delete all files in directory recursively
      for (const entry of entries) {
        if (entry.type === "file") {
          await this.deleteFile(entry.path);
        } else if (entry.type === "dir") {
          await this.rm(entry.path, options);
        }
      }
    } catch (error: any) {
      // If it's not a directory, try to delete as file
      if (error.message?.includes("not a directory")) {
        await this.deleteFile(normalizedPath);
      } else if (!force) {
        throw error;
      }
    }
  }

  /**
   * Remove directory (fs.promises.rmdir compatible)
   */
  async rmdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    await this.rm(path, options);
  }

  /**
   * Remove file (fs.promises.unlink compatible)
   */
  async unlink(path: string): Promise<void> {
    await this.deleteFile(path);
  }

  /**
   * Append to file (fs.promises.appendFile compatible)
   */
  async appendFile(
    path: string,
    data: string | Buffer,
    options?: WriteFileOptions
  ): Promise<void> {
    const normalizedPath = this.normalizePath(path);
    let existingContent: Buffer;

    try {
      existingContent = await this.readFile(normalizedPath);
    } catch (error) {
      // File doesn't exist, that's fine
      existingContent = Buffer.alloc(0);
    }

    const newData = Buffer.isBuffer(data) ? data : Buffer.from(data, options?.encoding || "utf8");
    const combined = Buffer.concat([existingContent, newData]);
    await this.writeFile(normalizedPath, combined);
  }

  /**
   * Copy file (fs.promises.copyFile compatible)
   */
  async copyFile(src: string, dest: string): Promise<void> {
    const content = await this.readFile(src);
    await this.writeFile(dest, content);
  }

  /**
   * Rename/move file (fs.promises.rename compatible)
   */
  async rename(oldPath: string, newPath: string): Promise<void> {
    const content = await this.readFile(oldPath);
    await this.writeFile(newPath, content);
    await this.deleteFile(oldPath);
  }

  // ==================== CALLBACK-BASED API ====================

  /**
   * Read file with callback (fs.readFile compatible)
   */
  readFileCallback(
    path: string,
    callback: (err: Error | null, data?: Buffer) => void
  ): void;
  readFileCallback(
    path: string,
    options: ReadFileOptions | BufferEncoding,
    callback: (err: Error | null, data?: Buffer | string) => void
  ): void;
  readFileCallback(
    path: string,
    optionsOrCallback: ReadFileOptions | BufferEncoding | ((err: Error | null, data?: Buffer) => void),
    callback?: (err: Error | null, data?: Buffer | string) => void
  ): void {
    const isCallbackOnly = typeof optionsOrCallback === "function";
    const cb = isCallbackOnly ? optionsOrCallback : callback!;
    const options = isCallbackOnly ? undefined : optionsOrCallback;

    this.readFile(path)
      .then((data) => {
        if (typeof options === "string") {
          (cb as (err: Error | null, data?: string) => void)(null, data.toString(options as BufferEncoding));
        } else if (options && typeof options === "object" && options.encoding) {
          (cb as (err: Error | null, data?: string) => void)(null, data.toString(options.encoding as BufferEncoding));
        } else {
          cb(null, data);
        }
      })
      .catch((err) => cb(err));
  }

  /**
   * Write file with callback (fs.writeFile compatible)
   */
  writeFileCallback(
    path: string,
    data: string | Buffer,
    callback: (err: Error | null) => void
  ): void;
  writeFileCallback(
    path: string,
    data: string | Buffer,
    options: WriteFileOptions | BufferEncoding,
    callback: (err: Error | null) => void
  ): void;
  writeFileCallback(
    path: string,
    data: string | Buffer,
    optionsOrCallback: WriteFileOptions | BufferEncoding | ((err: Error | null) => void),
    callback?: (err: Error | null) => void
  ): void {
    const cb = typeof optionsOrCallback === "function" ? optionsOrCallback : callback!;

    this.writeFile(path, data)
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  /**
   * Read directory with callback (fs.readdir compatible)
   */
  readdirCallback(
    path: string,
    callback: (err: Error | null, files?: string[]) => void
  ): void;
  readdirCallback(
    path: string,
    options: ReaddirOptions,
    callback: (err: Error | null, files?: string[] | Dirent[]) => void
  ): void;
  readdirCallback(
    path: string,
    optionsOrCallback: ReaddirOptions | ((err: Error | null, files?: string[]) => void),
    callback?: (err: Error | null, files?: string[] | Dirent[]) => void
  ): void {
    const cb = typeof optionsOrCallback === "function" ? optionsOrCallback : callback!;
    const options = typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;

    this.readdir(path)
      .then((entries) => {
        if (options?.withFileTypes) {
          const dirents = entries.map((e) => new Dirent(e.name, e.type));
          (cb as (err: Error | null, files?: Dirent[]) => void)(null, dirents);
        } else {
          cb(null, entries.map((e) => e.name));
        }
      })
      .catch((err) => cb(err));
  }

  /**
   * Stat with callback (fs.stat compatible)
   */
  statCallback(
    path: string,
    callback: (err: Error | null, stats?: Stats) => void
  ): void {
    this.stat(path)
      .then((stats) => callback(null, stats))
      .catch((err) => callback(err));
  }

  /**
   * Mkdir with callback (fs.mkdir compatible)
   */
  mkdirCallback(
    path: string,
    callback: (err: Error | null) => void
  ): void;
  mkdirCallback(
    path: string,
    options: MkdirOptions,
    callback: (err: Error | null) => void
  ): void;
  mkdirCallback(
    path: string,
    optionsOrCallback: MkdirOptions | ((err: Error | null) => void),
    callback?: (err: Error | null) => void
  ): void {
    const cb = typeof optionsOrCallback === "function" ? optionsOrCallback : callback!;
    const options = typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;

    this.mkdir(path, options)
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  /**
   * Unlink with callback (fs.unlink compatible)
   */
  unlinkCallback(path: string, callback: (err: Error | null) => void): void {
    this.unlink(path)
      .then(() => callback(null))
      .catch((err) => callback(err));
  }

  /**
   * Rmdir with callback (fs.rmdir compatible)
   */
  rmdirCallback(
    path: string,
    callback: (err: Error | null) => void
  ): void;
  rmdirCallback(
    path: string,
    options: { recursive?: boolean },
    callback: (err: Error | null) => void
  ): void;
  rmdirCallback(
    path: string,
    optionsOrCallback: { recursive?: boolean } | ((err: Error | null) => void),
    callback?: (err: Error | null) => void
  ): void {
    const cb = typeof optionsOrCallback === "function" ? optionsOrCallback : callback!;
    const options = typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;

    this.rmdir(path, options)
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  /**
   * Exists with callback (fs.exists compatible - deprecated but commonly used)
   */
  existsCallback(path: string, callback: (exists: boolean) => void): void {
    this.exists(path).then(callback);
  }

  // ==================== SYNCHRONOUS API (NOT SUPPORTED) ====================

  /**
   * Synchronous operations are not supported for remote filesystems
   */
  readFileSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  writeFileSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  readdirSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  statSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  mkdirSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  unlinkSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  rmdirSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  existsSync(): never {
    throw new Error("Synchronous operations are not supported for GitHubFS");
  }

  // ==================== PRIVATE HELPERS ====================

  private createStats(size: number, isDirectory: boolean): Stats {
    const now = new Date();
    return {
      isFile: () => !isDirectory,
      isDirectory: () => isDirectory,
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isSymbolicLink: () => false,
      isFIFO: () => false,
      isSocket: () => false,
      size,
      mode: isDirectory ? 0o040755 : 0o100644,
      mtime: now,
      atime: now,
      ctime: now,
      birthtime: now,
    };
  }

  private normalizePath(path: string): string {
    // Remove leading/trailing slashes and normalize
    return path.replace(/^\/+|\/+$/g, "");
  }

  private generateSessionId(): string {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
  }

  private getScope(): UncommittedChangesScope {
    return {
      namespace: this.namespace,
      sessionId: this.currentSession!.id,
    };
  }

  private async saveSessionMetadata(): Promise<void> {
    if (!this.currentSession) return;

    const data: WorkSessionData = {
      id: this.currentSession.id,
      createdAt: this.currentSession.createdAt,
      modifiedFiles: Array.from(this.currentSession.modifiedFiles),
      deletedFiles: Array.from(this.currentSession.deletedFiles),
    };

    await this.store.setSession(this.namespace, data);
  }

  private async writeToStore(
    path: string,
    content: StagedFileContent
  ): Promise<void> {
    await this.store.setFile(this.getScope(), path, content);
  }

  private async readFromStore(path: string): Promise<StagedFileContent | null> {
    return await this.store.getFile(this.getScope(), path);
  }

  private async deleteFromStore(path: string): Promise<void> {
    await this.store.deleteFile(this.getScope(), path);
  }

  private async clearWorkSession(): Promise<void> {
    if (!this.currentSession) return;

    const scope = this.getScope();
    const paths = Array.from(this.currentSession.modifiedFiles);

    // Drop every staged file, then the session metadata
    if (paths.length > 0) {
      if (this.store.deleteFiles) {
        await this.store.deleteFiles(scope, paths);
      } else {
        for (const path of paths) {
          await this.store.deleteFile(scope, path);
        }
      }
    }

    await this.store.deleteSession(this.namespace);
  }

  /**
   * Turn a staged file into a tree entry, or null when nothing is staged.
   *
   * Inline tree content is interpreted as UTF-8 by GitHub, so binary files go
   * through a base64 blob instead.
   */
  private async buildTreeEntry(filePath: string): Promise<TreeEntry | null> {
    const content = await this.readFromStore(filePath);
    if (content === null) {
      return null;
    }

    if (typeof content === "string") {
      return { path: filePath, mode: "100644", type: "blob", content };
    }

    const { data: blob } = await this.octokit.git.createBlob({
      owner: this.owner,
      repo: this.repoName,
      content: content.toString("base64"),
      encoding: "base64",
    });

    return { path: filePath, mode: "100644", type: "blob", sha: blob.sha };
  }

  private async writeToGitHub(path: string, content: Buffer | string): Promise<void> {
    const contentStr = Buffer.isBuffer(content)
      ? content.toString("base64")
      : Buffer.from(content).toString("base64");

    // Check if file exists to get its SHA
    let sha: string | undefined;
    try {
      const { data } = await this.octokit.repos.getContent({
        owner: this.owner,
        repo: this.repoName,
        path,
        ref: this.branch,
      });

      if (!Array.isArray(data) && data.type === "file") {
        sha = data.sha;
      }
    } catch (error: any) {
      // File doesn't exist, that's fine
      if (error.status !== 404) {
        throw error;
      }
    }

    // Create or update the file
    await this.octokit.repos.createOrUpdateFileContents({
      owner: this.owner,
      repo: this.repoName,
      path,
      message: `Update ${path}`,
      content: contentStr,
      branch: this.branch,
      sha,
    });
  }

  private async readFromGitHub(path: string): Promise<Buffer> {
    const { data } = await this.octokit.repos.getContent({
      owner: this.owner,
      repo: this.repoName,
      path,
      ref: this.branch,
    });

    if (Array.isArray(data) || data.type !== "file") {
      throw new Error(`Path is not a file: ${path}`);
    }

    // Content is base64 encoded
    return Buffer.from(data.content, "base64");
  }

  private async deleteFromGitHub(path: string): Promise<void> {
    // Get the file's SHA
    const { data } = await this.octokit.repos.getContent({
      owner: this.owner,
      repo: this.repoName,
      path,
      ref: this.branch,
    });

    if (Array.isArray(data) || data.type !== "file") {
      throw new Error(`Path is not a file: ${path}`);
    }

    // Delete the file
    await this.octokit.repos.deleteFile({
      owner: this.owner,
      repo: this.repoName,
      path,
      message: `Delete ${path}`,
      sha: data.sha,
      branch: this.branch,
    });
  }
}

/**
 * The store contract and the bundled implementations, reachable from the class
 * itself: `GitHubFS.UncommittedChangesStore`,
 * `new GitHubFS.MemoryUncommittedChangesStore()`,
 * `new GitHubFS.UpstashUncommittedChangesStore()`.
 */
export namespace GitHubFS {
  export type UncommittedChangesStore = stores.UncommittedChangesStore;
  export type UncommittedChangesScope = stores.UncommittedChangesScope;
  export type StagedFileContent = stores.StagedFileContent;

  export type MemoryUncommittedChangesStore =
    stores.MemoryUncommittedChangesStore;
  export const MemoryUncommittedChangesStore =
    stores.MemoryUncommittedChangesStore;

  export type UpstashUncommittedChangesStore =
    stores.UpstashUncommittedChangesStore;
  export const UpstashUncommittedChangesStore =
    stores.UpstashUncommittedChangesStore;

  export type UpstashUncommittedChangesStoreOptions =
    stores.UpstashUncommittedChangesStoreOptions;
  export type RedisLikeClient = stores.RedisLikeClient;

  export const getDefaultUncommittedChangesStore =
    stores.getDefaultUncommittedChangesStore;
  export const encodeStagedFileContent = stores.encodeStagedFileContent;
  export const decodeStagedFileContent = stores.decodeStagedFileContent;
}

