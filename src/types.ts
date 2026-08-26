import type { UncommittedChangesStore } from "./stores/UncommittedChangesStore";

/**
 * Configuration options for GitHubFS
 */
export interface GitHubFSConfig {
  /** GitHub repository in format "owner/repo" */
  repo: string;
  /** Namespace used to group work sessions in the store */
  namespace?: string;
  /** Default branch (defaults to "main") */
  branch?: string;
  /**
   * GitHub access token. Defaults to the `GITHUB_TOKEN` environment variable.
   */
  token?: string;
  /**
   * `fetch` implementation used for GitHub API calls. Defaults to the global
   * one. Useful behind a proxy, on a custom runtime, or in tests.
   */
  fetch?: typeof globalThis.fetch;
  /**
   * Where uncommitted changes are staged while in commit mode. Defaults to a
   * process-wide in-memory store, so no external service is required.
   */
  store?: UncommittedChangesStore;
}

/**
 * Mode of operation for the file system
 */
export enum FSMode {
  /** Write directly to GitHub on each operation */
  INSTANT = "instant",
  /** Stage changes in the store and commit later */
  COMMIT = "commit",
}

/**
 * Metadata for a work session
 */
export interface WorkSession {
  /** Unique identifier for the work session */
  id: string;
  /** Timestamp when the session was created */
  createdAt: number;
  /** Files that have been modified in this session */
  modifiedFiles: Set<string>;
  /** Files that have been deleted in this session */
  deletedFiles: Set<string>;
}

/**
 * Serialized version of WorkSession, as handed to an UncommittedChangesStore
 */
export interface WorkSessionData {
  id: string;
  createdAt: number;
  modifiedFiles: string[];
  deletedFiles: string[];
}

/**
 * Options for mkdir operation
 */
export interface MkdirOptions {
  recursive?: boolean;
}

/**
 * Directory entry returned by readdir
 */
export interface DirEntry {
  name: string;
  type: "file" | "dir";
  path: string;
  sha?: string;
  size?: number;
}

/**
 * Stats object compatible with Node.js fs.Stats
 */
export interface Stats {
  isFile(): boolean;
  isDirectory(): boolean;
  isBlockDevice(): boolean;
  isCharacterDevice(): boolean;
  isSymbolicLink(): boolean;
  isFIFO(): boolean;
  isSocket(): boolean;
  size: number;
  mode: number;
  mtime: Date;
  atime: Date;
  ctime: Date;
  birthtime: Date;
}

/**
 * Options for writeFile operation
 */
export interface WriteFileOptions {
  encoding?: BufferEncoding | null;
  mode?: number;
  flag?: string;
}

/**
 * Options for readFile operation
 */
export interface ReadFileOptions {
  encoding?: BufferEncoding | null;
  flag?: string;
}

/**
 * Options for readdir operation
 */
export interface ReaddirOptions {
  encoding?: BufferEncoding | null;
  withFileTypes?: boolean;
}

/**
 * Options for rm operation
 */
export interface RmOptions {
  force?: boolean;
  recursive?: boolean;
}

/**
 * Dirent object compatible with Node.js fs.Dirent
 */
export class Dirent {
  constructor(public name: string, private type: "file" | "dir") {}

  isFile(): boolean {
    return this.type === "file";
  }

  isDirectory(): boolean {
    return this.type === "dir";
  }

  isBlockDevice(): boolean {
    return false;
  }

  isCharacterDevice(): boolean {
    return false;
  }

  isSymbolicLink(): boolean {
    return false;
  }

  isFIFO(): boolean {
    return false;
  }

  isSocket(): boolean {
    return false;
  }
}

