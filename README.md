# github-filesystem

A TypeScript library that lets you work with a GitHub repository like a file system. Write straight to GitHub, or stage a batch of changes and land them as a single commit.

Nothing but a GitHub token is required. Staged changes are kept in memory by default; Upstash KV (or any backend you like) is opt-in.

## Features

- 🚀 **Instant mode**: every write is its own commit on GitHub
- 📦 **Commit mode**: stage many changes, commit them together
- 🔌 **Pluggable store**: staged changes live in memory by default, in Upstash KV, or in a store you write yourself
- 💾 **Resume work**: pick an interrupted session back up (with a store that outlives the process)
- 📁 **Node.js `fs` compatible**: drop-in replacement for most of `fs.promises`
- 🔁 **Callbacks too**: promise and callback flavours of every operation
- 🔑 **Bring your own auth**: a PAT from the environment, a token you pass in, or a short-lived token from Vercel Connect

## Installation

```bash
npm install @smarcombes/github-filesystem
```

That is all you need. `@upstash/redis` is an **optional** peer dependency, only required if you choose the Upstash store:

```bash
npm install @upstash/redis   # only for UpstashUncommittedChangesStore
```

## Quick start

```typescript
import { GitHubFS } from "@smarcombes/github-filesystem";

// Reads GITHUB_TOKEN from the environment. No other service required.
const fs = new GitHubFS({ repo: "acme/website" });

// Instant mode: this creates a commit right away
await fs.writeFile("docs/hello.md", "# Hello World");

const content = await fs.readFile("docs/hello.md");
console.log(content.toString());
```

Batching changes into one commit is just as simple, and still needs no external service:

```typescript
await fs.startWork(); // staged in memory from here on

await fs.writeFile("docs/a.md", "First");
await fs.writeFile("docs/b.md", "Second");
await fs.deleteFile("docs/old.md");

await fs.commitWork("Refresh the docs"); // one commit with all three changes
```

## Getting a GitHub token

GitHubFS talks to the GitHub REST API, so it needs a token that may read and write repository contents. It takes the token from `config.token`, falling back to the `GITHUB_TOKEN` environment variable:

```typescript
// From the environment (GITHUB_TOKEN)
const fromEnv = new GitHubFS({ repo: "acme/website" });

// Or passed explicitly (secret manager, database, per-tenant setting, ...)
const explicit = new GitHubFS({ repo: "acme/website", token: myToken });
```

You have three practical ways to get that token.

### Option 1 — Fine-grained personal access token (recommended for scripts)

Scoped to the exact repositories you name, and the option to prefer for anything you run yourself.

1. Go to [github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens) (**Settings → Developer settings → Personal access tokens → Fine-grained tokens**).
2. Select **Generate new token**.
3. Pick the **Resource owner** (you, or the organization that owns the repository).
4. Under **Repository access**, choose **Only select repositories** and pick the repositories GitHubFS will touch.
5. Under **Repository permissions**, set:
   - **Contents**: *Read and write* — required for reading files, committing and deleting.
   - **Metadata**: *Read-only* — GitHub selects this automatically.
6. Generate the token and copy it. It starts with `github_pat_`.

> Organization-owned repositories may require an owner to approve the token before it works.

```bash
# .env
GITHUB_TOKEN=github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEF
```

```typescript
import "dotenv/config";
import { GitHubFS } from "@smarcombes/github-filesystem";

const fs = new GitHubFS({ repo: "acme/website" });
await fs.writeFile("notes.md", "Written with a fine-grained PAT");
```

### Option 2 — Classic personal access token

Older, coarser (it covers every repository you can access), but still the quickest thing to create.

1. Go to [github.com/settings/tokens](https://github.com/settings/tokens) (**Settings → Developer settings → Personal access tokens → Tokens (classic)**).
2. Select **Generate new token (classic)**.
3. Tick the **repo** scope (or only **public_repo** if you exclusively touch public repositories).
4. Generate the token and copy it. It starts with `ghp_`.

```bash
# .env
GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789
```

### Option 3 — Vercel Connect (recommended for deployed apps and agents)

[Vercel Connect](https://vercel.com/docs/connect) mints **short-lived** GitHub tokens at runtime, so no GitHub credential ever sits in your environment variables. You create a GitHub connector once for your team, then ask for a token when you need one. Details: [Connect + GitHub](https://vercel.com/connect/github), [Quickstart](https://vercel.com/docs/connect/quickstart), [Tokens](https://vercel.com/docs/connect/concepts/tokens).

Set it up once, from the project that will use it:

```bash
npm install @vercel/connect

vercel link                                     # link the directory to a Vercel project
vercel connect create github --name acme-github  # create the GitHub connector
vercel env pull                                 # writes VERCEL_OIDC_TOKEN to .env.local
```

On Vercel, the SDK authenticates with the OIDC token that Vercel injects automatically; locally it uses the one `vercel env pull` wrote (re-run it when it expires).

Then mint a token and hand it to GitHubFS:

```typescript
import { getToken } from "@vercel/connect";
import { GitHubFS } from "@smarcombes/github-filesystem";

export async function POST(request: Request) {
  // App-subject tokens act as the connector itself: no end-user consent needed
  const token = await getToken("github/acme-github", {
    subject: { type: "app" },
  });

  const fs = new GitHubFS({ repo: "acme/website", token });

  await fs.startWork();
  await fs.writeFile("content/post.md", "# Published from an agent");
  await fs.commitWork("Publish new post");

  return new Response("ok");
}
```

Notes that matter in practice:

- **Mint per request.** Connect tokens expire, so build the `GitHubFS` instance where you use it rather than keeping one for the lifetime of the process. `getToken` caches in-process and refreshes automatically, so this is cheap.
- **Never persist the token** in a long-lived environment variable.
- **Multiple organizations?** Pass `installationId` to target a specific GitHub organization: `getToken("github/acme-github", { subject: { type: "app" }, installationId: "inst_..." })`.
- **Acting as a user** instead of the app: use `subject: { type: "user", id: yourUserId }`, and handle `UserAuthorizationRequiredError` by sending the user through `startAuthorization` once.
- **Outside Vercel** (CI, your laptop without OIDC): pass a Vercel access token through `getToken`'s `vercelToken` option.

### Which one should I use?

| Situation | Use |
| --- | --- |
| Local script, cron job, CI you control | Fine-grained PAT |
| Quick experiment, many repositories | Classic PAT |
| App or agent deployed on Vercel | Vercel Connect |
| Running inside GitHub Actions | The workflow's built-in `GITHUB_TOKEN`, with `permissions: contents: write` |

## Choosing a store

While in commit mode, changes have to live somewhere until you call `commitWork()`. That somewhere is an `UncommittedChangesStore`, and it is fully pluggable.

```typescript
const fs = new GitHubFS({
  repo: "acme/website",
  namespace: "docs-bot", // groups sessions inside the store
  store: myStore,        // optional
});
```

Instant mode never touches the store at all.

### Default: in-memory (no setup)

Leave `store` out and GitHubFS uses a process-wide in-memory store:

```typescript
const fs = new GitHubFS({ repo: "acme/website" });

await fs.startWork();
await fs.writeFile("docs/a.md", "staged in memory");
await fs.commitWork("Add a.md");
```

- Every `GitHubFS` in the process shares it, so one instance can `resumeWork()` a session another one started with the same `namespace`.
- Staged changes disappear when the process exits, and are invisible to other processes or machines.
- Sessions are keyed by `namespace` only (it defaults to `"default"`), so give each repository or workflow its own namespace if several of them run side by side.

Want an isolated store instead of the shared one (in tests, for example)? Create your own:

```typescript
import { GitHubFS, MemoryUncommittedChangesStore } from "@smarcombes/github-filesystem";

const fs = new GitHubFS({
  repo: "acme/website",
  store: new MemoryUncommittedChangesStore(),
});
```

### Upstash KV (sessions that outlive the process)

Reach for this when a session must survive a restart or be shared: serverless functions, several workers, or a long job resumed later.

```bash
npm install @upstash/redis
```

```bash
# .env — create a database at https://console.upstash.com and copy the REST credentials
UPSTASH_REDIS_REST_URL=https://your-db.upstash.io
UPSTASH_REDIS_REST_TOKEN=your_upstash_token
```

```typescript
import { GitHubFS, UpstashUncommittedChangesStore } from "@smarcombes/github-filesystem";

const fs = new GitHubFS({
  repo: "acme/website",
  namespace: "docs-bot",
  store: new UpstashUncommittedChangesStore(), // reads the env vars above
});

// Later, in another process or another lambda invocation:
const resumed = await fs.resumeWork();
```

Credentials can also be passed explicitly, or you can hand over a client you already built:

```typescript
import { Redis } from "@upstash/redis";

new UpstashUncommittedChangesStore({
  url: process.env.MY_KV_URL,
  token: process.env.MY_KV_TOKEN,
});

new UpstashUncommittedChangesStore({
  redis: Redis.fromEnv(), // any client with get/set/del works
});
```

**Options**

| Option | Default | Description |
| --- | --- | --- |
| `redis` | built from `url`/`token` | An existing client. Skips loading `@upstash/redis` entirely. |
| `url` | `UPSTASH_REDIS_REST_URL`, then `KV_REST_API_URL` | Upstash REST URL. |
| `token` | `UPSTASH_REDIS_REST_TOKEN`, then `KV_REST_API_TOKEN` | Upstash REST token. |
| `ttlSeconds` | `2592000` (30 days) | Expiry set on every key. |
| `keyPrefix` | `github-fs://` | Prefix for every key written. |

Keys are laid out as `{keyPrefix}{namespace}/session` for session metadata and `{keyPrefix}{namespace}/{sessionId}/{filePath}` for staged files.

### Your own store

Implement `GitHubFS.UncommittedChangesStore` (also exported as `UncommittedChangesStore`) and pass it in. Anything works: Redis, Postgres, S3, the local disk, a KV binding.

```typescript
import {
  GitHubFS,
  encodeStagedFileContent,
  decodeStagedFileContent,
  type StagedFileContent,
  type UncommittedChangesScope,
  type WorkSessionData,
} from "@smarcombes/github-filesystem";

// Whatever client your backend gives you
type MyRedisClient = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
};

class RedisStore implements GitHubFS.UncommittedChangesStore {
  constructor(private redis: MyRedisClient) {}

  // --- session metadata, one per namespace ---
  async getSession(namespace: string): Promise<WorkSessionData | null> {
    const raw = await this.redis.get(`session:${namespace}`);
    return raw ? (JSON.parse(raw) as WorkSessionData) : null;
  }

  async setSession(namespace: string, session: WorkSessionData): Promise<void> {
    await this.redis.set(`session:${namespace}`, JSON.stringify(session));
  }

  async deleteSession(namespace: string): Promise<void> {
    await this.redis.del(`session:${namespace}`);
  }

  // --- staged file contents ---
  async getFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<StagedFileContent | null> {
    const raw = await this.redis.get(this.key(scope, path));
    // The helpers keep text as text and binary as a Buffer
    return raw === null ? null : decodeStagedFileContent(raw);
  }

  async setFile(
    scope: UncommittedChangesScope,
    path: string,
    content: StagedFileContent
  ): Promise<void> {
    await this.redis.set(this.key(scope, path), encodeStagedFileContent(content));
  }

  async deleteFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<void> {
    await this.redis.del(this.key(scope, path));
  }

  // Optional: batch delete. Omit it and GitHubFS deletes one by one.
  async deleteFiles(
    scope: UncommittedChangesScope,
    paths: string[]
  ): Promise<void> {
    await this.redis.del(...paths.map((path) => this.key(scope, path)));
  }

  private key(scope: UncommittedChangesScope, path: string): string {
    return `file:${scope.namespace}:${scope.sessionId}:${path}`;
  }
}

const fs = new GitHubFS({ repo: "acme/website", store: new RedisStore(myRedisClient) });
```

Contract in brief:

| Member | Required | Contract |
| --- | --- | --- |
| `getSession(namespace)` | yes | The resumable session for that namespace, or `null`. |
| `setSession(namespace, session)` | yes | Persist session metadata, replacing any previous one. |
| `deleteSession(namespace)` | yes | Forget the session metadata. |
| `getFile(scope, path)` | yes | Staged content, or `null` when not staged. Return the same kind (`Buffer` or `string`) that was written. |
| `setFile(scope, path, content)` | yes | Stage content, replacing anything already staged for that path. |
| `deleteFile(scope, path)` | yes | Unstage a path. Unstaging a path that is not staged is not an error. |
| `deleteFiles(scope, paths)` | no | Batch version of `deleteFile`. |

`scope` is `{ namespace, sessionId }`. `encodeStagedFileContent` / `decodeStagedFileContent` are exported so string-only backends can round-trip binary files without inventing their own encoding.

Everything is reachable from the class too, if you prefer one import: `GitHubFS.UncommittedChangesStore`, `GitHubFS.MemoryUncommittedChangesStore`, `GitHubFS.UpstashUncommittedChangesStore`, `GitHubFS.getDefaultUncommittedChangesStore()`.

## Modes

### Instant mode

Every operation hits the GitHub API immediately, and every write or delete creates its own commit. This is the mode a fresh `GitHubFS` starts in.

```typescript
await fs.writeFile("docs/README.md", "# Hello World");

const content = await fs.readFile("docs/README.md");

const entries = await fs.readdir("docs");
entries.forEach((entry) => console.log(`${entry.name} (${entry.type})`));

await fs.mkdir("src/components", { recursive: true });

await fs.deleteFile("old-file.txt");
```

### Commit mode

Between `startWork()` and `commitWork()`, changes are staged in the store and reads see your staged version first:

```typescript
const sessionId = await fs.startWork();

await fs.writeFile("file1.txt", "Content 1");
await fs.writeFile("file2.txt", "Content 2");
await fs.mkdir("new-folder", { recursive: true });
await fs.deleteFile("old-file.txt");

const content = await fs.readFile("file1.txt"); // reads the staged copy

await fs.commitWork("Add multiple files and reorganize structure");
```

### Resuming and cancelling

```typescript
// Resume the last session for this namespace, if any
const sessionId = await fs.resumeWork();

if (sessionId) {
  await fs.writeFile("another-file.txt", "More content");
  await fs.commitWork("Complete the interrupted work");
}
```

```typescript
await fs.startWork();
await fs.writeFile("temp.txt", "Temporary content");
await fs.cancelWork(); // staged changes are discarded, nothing is committed
```

`resumeWork()` across processes needs a store that outlives the process (Upstash, or your own). With the default memory store it only works within the same process.

## Node.js fs Compatible API

GitHubFS implements a Node.js `fs`-compatible API, making it a drop-in replacement for most file system operations (except for `startWork`/`commitWork`/`cancelWork` which are GitHubFS-specific).

### fs.promises API (Recommended)

All methods return Promises and work exactly like Node.js `fs.promises`:

```typescript
import { GitHubFS } from "@smarcombes/github-filesystem";

const fs = new GitHubFS({ repo: "owner/repo" });

// Read/write files
await fs.readFile("file.txt");
await fs.writeFile("file.txt", "content");
await fs.appendFile("file.txt", "more content");

// File operations
await fs.copyFile("src.txt", "dest.txt");
await fs.rename("old.txt", "new.txt");
await fs.unlink("file.txt");

// Directory operations
await fs.readdir("path/to/dir");
await fs.mkdir("new-dir", { recursive: true });
await fs.rmdir("dir", { recursive: true });
await fs.rm("file-or-dir", { recursive: true, force: true });

// File info
const stats = await fs.stat("file.txt");
console.log(stats.isFile(), stats.isDirectory(), stats.size);

await fs.access("file.txt"); // Check if file exists
const exists = await fs.exists("file.txt"); // Returns boolean
```

### Callback-based API

For compatibility with older code, callback-based methods are also available:

```typescript
// Read file with callback
fs.readFileCallback("file.txt", (err, data) => {
  if (err) throw err;
  console.log(data.toString());
});

// Write file with callback
fs.writeFileCallback("file.txt", "content", (err) => {
  if (err) throw err;
  console.log("File written!");
});

// Read directory with callback
fs.readdirCallback("path", (err, files) => {
  if (err) throw err;
  console.log(files);
});

// Stat with callback
fs.statCallback("file.txt", (err, stats) => {
  if (err) throw err;
  console.log(stats.isFile());
});

// Other callback methods:
// mkdirCallback, unlinkCallback, rmdirCallback, existsCallback
```

### Synchronous API (Not Supported)

Synchronous operations are not supported for remote filesystems and will throw an error:

```typescript
try {
  fs.readFileSync("file.txt"); // Throws error
} catch (error) {
  console.error("Synchronous operations are not supported");
}
```

### Using as a Drop-in Replacement

You can use GitHubFS as a drop-in replacement for `fs.promises`:

```typescript
// Before (using Node.js fs)
import { promises as fs } from "fs";

// After (using GitHubFS)
import { GitHubFS } from "@smarcombes/github-filesystem";
const fs = new GitHubFS({ repo: "owner/repo" });

// All your existing code works the same!
const content = await fs.readFile("file.txt");
await fs.writeFile("output.txt", content);
const files = await fs.readdir(".");
```

**Note**: The only difference is you need to use `startWork()`/`commitWork()` if you want to batch changes, otherwise each operation creates an immediate commit.

## API Reference

### Constructor

```typescript
new GitHubFS(config: GitHubFSConfig)
```

**Config Options:**

| Option | Required | Default | Description |
| --- | --- | --- | --- |
| `repo` | yes | — | Repository as `"owner/repo"` |
| `token` | no | `process.env.GITHUB_TOKEN` | GitHub access token |
| `branch` | no | `"main"` | Branch to read from and commit to |
| `namespace` | no | `"default"` | Groups work sessions inside the store |
| `store` | no | process-wide memory store | Where uncommitted changes are staged |
| `fetch` | no | global `fetch` | `fetch` used for GitHub API calls (proxies, custom runtimes, tests) |

**Environment variables**

| Variable | When it is used |
| --- | --- |
| `GITHUB_TOKEN` | Whenever `config.token` is not set |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Only by `UpstashUncommittedChangesStore` when it builds its own client (`KV_REST_API_URL` / `KV_REST_API_TOKEN` also accepted) |

### Mode Management

#### `startWork(): Promise<string>`
Start a work session (commit mode). Returns the session ID.

#### `resumeWork(): Promise<string | null>`
Resume the last work session for this namespace. Returns the session ID if found, null otherwise.

#### `commitWork(message: string): Promise<void>`
Commit all staged changes to GitHub with the given commit message.

#### `cancelWork(): Promise<void>`
Cancel the current work session without committing changes.

#### `getMode(): FSMode`
Get the current mode ("instant" or "commit").

#### `getCurrentSessionId(): string | null`
Get the current work session ID (if in commit mode).

#### `getStore(): UncommittedChangesStore`
Get the store staging uncommitted changes for this instance.

### File Operations (fs.promises compatible)

#### `readFile(path: string, options?: ReadFileOptions): Promise<Buffer>`
Read a file. In commit mode, checks the store first, then falls back to GitHub.

#### `writeFile(path: string, content: Buffer | string, options?: WriteFileOptions): Promise<void>`
Write a file. In instant mode, creates a commit immediately. In commit mode, stages the change in the store.

#### `appendFile(path: string, data: string | Buffer, options?: WriteFileOptions): Promise<void>`
Append to a file. Creates the file if it doesn't exist.

#### `copyFile(src: string, dest: string): Promise<void>`
Copy a file from source to destination.

#### `rename(oldPath: string, newPath: string): Promise<void>`
Rename or move a file.

#### `unlink(path: string): Promise<void>`
Delete a file. Alias for `deleteFile()`.

#### `deleteFile(path: string): Promise<void>`
Delete a file. In instant mode, creates a commit immediately. In commit mode, stages the deletion.

#### `readdir(path: string, options?: ReaddirOptions): Promise<DirEntry[] | string[]>`
List directory contents. Returns an array of entries with name, type, path, and optional sha/size.

**Options:**
- `withFileTypes`: Return `Dirent` objects instead of strings (default: false)

#### `mkdir(path: string, options?: MkdirOptions): Promise<void>`
Create a directory. Since GitHub doesn't support empty directories, this creates a `.gitkeep` file.

**Options:**
- `recursive`: Create parent directories if they don't exist (default: false)

#### `rmdir(path: string, options?: { recursive?: boolean }): Promise<void>`
Remove a directory. Alias for `rm()`.

#### `rm(path: string, options?: RmOptions): Promise<void>`
Remove a file or directory.

**Options:**
- `recursive`: Remove directories and their contents recursively (default: false)
- `force`: Ignore errors if file doesn't exist (default: false)

#### `stat(path: string): Promise<Stats>`
Get file or directory statistics. Returns a `Stats` object with `isFile()`, `isDirectory()`, `size`, etc.

#### `lstat(path: string): Promise<Stats>`
Get file or directory statistics (alias for `stat()`, no symlink support).

#### `access(path: string, mode?: number): Promise<void>`
Check if a file exists and is accessible. Throws if not accessible.

#### `exists(path: string): Promise<boolean>`
Check if a file or directory exists. Returns `true` or `false`.

### Callback-based Methods

All promise-based methods have callback equivalents:
- `readFileCallback(path, [options], callback)`
- `writeFileCallback(path, data, [options], callback)`
- `readdirCallback(path, [options], callback)`
- `statCallback(path, callback)`
- `mkdirCallback(path, [options], callback)`
- `unlinkCallback(path, callback)`
- `rmdirCallback(path, [options], callback)`
- `existsCallback(path, callback)`

### Synchronous Methods (Not Supported)

These methods throw an error:
- `readFileSync()`, `writeFileSync()`, `readdirSync()`, `statSync()`, `mkdirSync()`, `unlinkSync()`, `rmdirSync()`, `existsSync()`

### Store Exports

| Export | Kind | Description |
| --- | --- | --- |
| `UncommittedChangesStore` | interface | The store contract (`GitHubFS.UncommittedChangesStore`) |
| `UncommittedChangesScope` | type | `{ namespace, sessionId }` passed to file methods |
| `StagedFileContent` | type | `Buffer \| string` |
| `MemoryUncommittedChangesStore` | class | In-memory store |
| `getDefaultUncommittedChangesStore()` | function | The process-wide memory store used by default |
| `UpstashUncommittedChangesStore` | class | Upstash KV store |
| `UpstashUncommittedChangesStoreOptions` | type | Its constructor options |
| `RedisLikeClient` | interface | Minimal `get`/`set`/`del` client the Upstash store accepts |
| `encodeStagedFileContent` / `decodeStagedFileContent` | functions | Round-trip text or binary content through a string-only backend |

## How It Works

### Instant mode
- Each operation calls the GitHub API directly
- Every write or delete creates a new commit
- Simple, but produces a lot of commits

### Commit mode
- Staged content goes to the configured store, keyed by `{namespace}/{sessionId}/{filePath}`
- Session metadata tracks which files were modified and which were deleted
- `commitWork()` builds a single commit containing everything (rebuilding the tree when there are deletions, since the GitHub API cannot delete through `base_tree`)
- Reads check the store first, then fall back to GitHub
- The store is emptied once the commit lands, or when you cancel

### Resuming
- Session metadata is stored per namespace, so `resumeWork()` finds the last session for that namespace
- With the default memory store this works within the process; with Upstash (or your own store) it works across processes and machines

## Examples

Runnable examples live in [`examples/`](./examples):

| File | What it covers |
| --- | --- |
| [`basic-usage.ts`](./examples/basic-usage.ts) | Instant mode, commit mode, resuming |
| [`stores.ts`](./examples/stores.ts) | Default, memory, Upstash and a custom disk-backed store |
| [`github-token.ts`](./examples/github-token.ts) | PAT from the environment, PAT passed in, Vercel Connect |
| [`batch-updates.ts`](./examples/batch-updates.ts) | Many edits in a single commit |
| [`safe-refactoring.ts`](./examples/safe-refactoring.ts) | Commit only when validation passes |
| [`fs-compatible-api.ts`](./examples/fs-compatible-api.ts) | The `fs.promises` and callback surface |
| [`complete-demo.ts`](./examples/complete-demo.ts) | Everything, end to end |

### Batch updates

```typescript
const fs = new GitHubFS({ repo: "acme/website" });

await fs.startWork();

for (const file of ["README.md", "CONTRIBUTING.md", "LICENSE"]) {
  const content = await fs.readFile(file);
  await fs.writeFile(file, content.toString().replace("2023", "2024"));
}

await fs.commitWork("Update copyright year to 2024");
```

### Commit only if it validates

```typescript
await fs.startWork();

try {
  await fs.writeFile("config.json", JSON.stringify(newConfig));
  await fs.deleteFile("old-config.json");

  if (await validateConfig()) {
    await fs.commitWork("Update configuration");
  } else {
    await fs.cancelWork();
  }
} catch (error) {
  await fs.cancelWork();
  throw error;
}
```

### Long-running task, resumed across invocations

```typescript
import { GitHubFS, UpstashUncommittedChangesStore } from "@smarcombes/github-filesystem";

const fs = new GitHubFS({
  repo: "acme/website",
  namespace: "nightly-import",
  store: new UpstashUncommittedChangesStore(), // survives restarts
});

const sessionId = (await fs.resumeWork()) ?? (await fs.startWork());

for (const file of largeFileList) {
  await processAndWrite(fs, file);
  // The process can die here and pick up where it left off
}

await fs.commitWork("Process all files");
```

## Environment Variables

Only `GITHUB_TOKEN` is needed for the default setup. See [`example.env`](./example.env).

```bash
# .env — required (unless you pass `token` yourself)
GITHUB_TOKEN=github_pat_your_token

# Optional: used by the examples
GITHUB_REPO=owner/repo

# Optional: only for UpstashUncommittedChangesStore
UPSTASH_REDIS_REST_URL=https://your-db.upstash.io
UPSTASH_REDIS_REST_TOKEN=your_upstash_token
```

## Error Handling

```typescript
try {
  await fs.readFile("non-existent.txt");
} catch (error) {
  console.error("File not found:", error);
}

try {
  await fs.startWork();
  await fs.startWork(); // Error: already in commit mode
} catch (error) {
  console.error("Cannot start work:", error);
}
```

Store-related failures are explicit too: `UpstashUncommittedChangesStore` throws when credentials are missing, and when `@upstash/redis` is not installed and no `redis` client was provided.

## Limitations

- GitHub API rate limits apply (5000 requests/hour for authenticated requests)
- Maximum file size: 100 MB (GitHub limit)
- The default memory store does not survive the process; use Upstash or your own store when it must
- `UpstashUncommittedChangesStore` expires keys after 30 days by default (`ttlSeconds`)
- Empty directories are not supported (GitHub limitation) - use `.gitkeep` files

## Development

```bash
npm install
npm run build
npm test                  # build, then run the test suite
npm run test:watch        # re-run tests as you edit
npm run typecheck         # tsc --noEmit on src
npm run typecheck:examples # same, including examples/
```

### Tests

The suite uses the Node.js built-in test runner (`node:test`), so there is no test framework to install, and it needs **no network access and no credentials**. It lives in [`tests/`](./tests):

| File | Covers |
| --- | --- |
| [`tests/github-fs.test.js`](./tests/github-fs.test.js) | Instant mode, commit mode, resuming, cancelling, listings, binary files, error cases |
| [`tests/stores.test.js`](./tests/stores.test.js) | The same contract applied to every store, plus per-store details and the encoding helpers |
| [`tests/helpers/fake-github.js`](./tests/helpers/fake-github.js) | An in-memory GitHub REST API used by the tests |

GitHub interactions are tested by handing GitHubFS a `fetch` that serves an in-memory repository. Requests still go through the real Octokit client, so URLs and payloads are exercised for real, and assertions can look at what actually landed:

```javascript
const { createFakeGitHub } = require("./helpers/fake-github.js");

const github = createFakeGitHub({ "README.md": "# Acme" });
const fs = new GitHubFS({
  repo: "acme/website",
  token: "test-token",
  fetch: github.fetch,
});

await fs.startWork();
await fs.writeFile("docs/a.md", "First");
await fs.writeFile("docs/b.md", "Second");
await fs.commitWork("Add docs");

github.commitMessages(); // ["Add docs"] — one commit, not two
github.paths();          // ["README.md", "docs/a.md", "docs/b.md"]
```

Useful invocations while working on a change:

```bash
node --test tests/stores.test.js                  # one file
node --test --test-name-pattern "binary"          # one test by name
node --test --experimental-test-coverage           # with coverage
```

### Testing your own code against GitHubFS

The `fetch` option is part of the public config, so you can do the same thing in your project: point GitHubFS at a fake or recorded GitHub API and assert on the commits your code produces, with no repository and no token involved. If you would rather not fake the API, inject a `GitHubFS` instance into your code and stub the handful of methods you use, or point it at a scratch repository with a fine-grained PAT limited to that repository.

## License

MIT

## Contributing

Contributions are welcome! Please open an issue or submit a pull request.
