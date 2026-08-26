import "dotenv/config";
import { promises as nodeFs } from "fs";
import * as os from "os";
import * as path from "path";
import {
  GitHubFS,
  MemoryUncommittedChangesStore,
  UpstashUncommittedChangesStore,
  decodeStagedFileContent,
  encodeStagedFileContent,
  type StagedFileContent,
  type UncommittedChangesScope,
  type WorkSessionData,
} from "../src";

/**
 * Where GitHubFS keeps changes while you are in commit mode is entirely up to
 * you. This example shows the four ways to pick a store.
 */

// 1. The default: nothing to configure. Uncommitted changes live in the memory
//    of the current process and are shared by every GitHubFS instance in it.
function defaultStore() {
  return new GitHubFS({
    repo: "acme/website",
    namespace: "docs-bot",
  });
}

// 2. An isolated memory store, so this instance cannot see (or clobber) the
//    sessions of other instances in the same process. Handy in tests.
function isolatedMemoryStore() {
  return new GitHubFS({
    repo: "acme/website",
    namespace: "docs-bot",
    store: new MemoryUncommittedChangesStore(),
  });
}

// 3. Upstash KV, for sessions that must outlive the process: serverless
//    functions, several workers, or a job resumed hours later.
//    Requires `npm install @upstash/redis` plus UPSTASH_REDIS_REST_URL and
//    UPSTASH_REDIS_REST_TOKEN in the environment.
function upstashStore() {
  return new GitHubFS({
    repo: "acme/website",
    namespace: "docs-bot",
    store: new UpstashUncommittedChangesStore({
      // Everything below is optional
      ttlSeconds: 7 * 24 * 60 * 60, // keep sessions for a week (default: 30 days)
      keyPrefix: "github-fs://",
    }),
  });
}

// 3b. Same thing with a client you already have (or a Redis-compatible one).
async function upstashStoreWithExistingClient() {
  const { Redis } = await import("@upstash/redis");

  return new GitHubFS({
    repo: "acme/website",
    namespace: "docs-bot",
    store: new UpstashUncommittedChangesStore({
      redis: new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL!,
        token: process.env.UPSTASH_REDIS_REST_TOKEN!,
      }),
    }),
  });
}

// 4. Your own backend. Implement GitHubFS.UncommittedChangesStore and plug it
//    in. This one stages changes in a directory on disk.
class DiskStore implements GitHubFS.UncommittedChangesStore {
  constructor(private readonly root = path.join(os.tmpdir(), "github-fs")) {}

  async getSession(namespace: string): Promise<WorkSessionData | null> {
    try {
      const raw = await nodeFs.readFile(this.sessionPath(namespace), "utf8");
      return JSON.parse(raw) as WorkSessionData;
    } catch {
      return null;
    }
  }

  async setSession(
    namespace: string,
    session: WorkSessionData
  ): Promise<void> {
    await nodeFs.mkdir(path.dirname(this.sessionPath(namespace)), {
      recursive: true,
    });
    await nodeFs.writeFile(
      this.sessionPath(namespace),
      JSON.stringify(session)
    );
  }

  async deleteSession(namespace: string): Promise<void> {
    await nodeFs.rm(this.sessionPath(namespace), { force: true });
  }

  async getFile(
    scope: UncommittedChangesScope,
    filePath: string
  ): Promise<StagedFileContent | null> {
    try {
      const raw = await nodeFs.readFile(this.filePath(scope, filePath), "utf8");
      // The helper keeps text as text and binary as a Buffer
      return decodeStagedFileContent(raw);
    } catch {
      return null;
    }
  }

  async setFile(
    scope: UncommittedChangesScope,
    filePath: string,
    content: StagedFileContent
  ): Promise<void> {
    const target = this.filePath(scope, filePath);
    await nodeFs.mkdir(path.dirname(target), { recursive: true });
    await nodeFs.writeFile(target, encodeStagedFileContent(content));
  }

  async deleteFile(
    scope: UncommittedChangesScope,
    filePath: string
  ): Promise<void> {
    await nodeFs.rm(this.filePath(scope, filePath), { force: true });
  }

  private sessionPath(namespace: string): string {
    return path.join(this.root, encodeURIComponent(namespace), "session.json");
  }

  private filePath(
    scope: UncommittedChangesScope,
    filePath: string
  ): string {
    return path.join(
      this.root,
      encodeURIComponent(scope.namespace),
      scope.sessionId,
      encodeURIComponent(filePath)
    );
  }
}

async function main() {
  // The store only matters between startWork() and commitWork()/cancelWork().
  const fs = new GitHubFS({
    repo: process.env.GITHUB_REPO || "acme/website",
    namespace: "stores-example",
    store: new DiskStore(),
  });

  await fs.startWork();
  await fs.writeFile("docs/notes.md", "# Notes\n\nStaged on disk.");

  // Reads see the staged content before anything reaches GitHub
  const staged = await fs.readFile("docs/notes.md");
  console.log("Staged content:", staged.toString());

  // await fs.commitWork("Add notes"); // uncomment to push a real commit
  await fs.cancelWork();

  // Unused here, but they typecheck and show the alternatives
  void defaultStore;
  void isolatedMemoryStore;
  void upstashStore;
  void upstashStoreWithExistingClient;
}

main().catch(console.error);
