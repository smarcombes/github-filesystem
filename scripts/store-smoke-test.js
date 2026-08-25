/**
 * Exercises the uncommitted-changes stores without touching the network.
 *
 * Run with `npm test` (builds first). Every GitHubFS operation used here is
 * store-only, so no GitHub API call is made.
 */
const assert = require("assert");
const {
  GitHubFS,
  MemoryUncommittedChangesStore,
  UpstashUncommittedChangesStore,
  getDefaultUncommittedChangesStore,
} = require("../dist/index.js");

process.env.GITHUB_TOKEN = process.env.GITHUB_TOKEN || "test-token";

/** Minimal stand-in for an @upstash/redis client, backed by a Map. */
class FakeRedis {
  constructor() {
    this.data = new Map();
    this.ttls = [];
  }

  async get(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  async set(key, value, options) {
    this.data.set(key, value);
    this.ttls.push(options && options.ex);
    return "OK";
  }

  async del(...keys) {
    let removed = 0;
    for (const key of keys) {
      if (this.data.delete(key)) removed++;
    }
    return removed;
  }
}

/** A store implementing only the required members (no batch delete). */
class MinimalStore {
  constructor() {
    this.sessions = new Map();
    this.files = new Map();
  }

  async getSession(namespace) {
    return this.sessions.get(namespace) || null;
  }

  async setSession(namespace, session) {
    this.sessions.set(namespace, session);
  }

  async deleteSession(namespace) {
    this.sessions.delete(namespace);
  }

  async getFile(scope, path) {
    const key = `${scope.namespace}/${scope.sessionId}/${path}`;
    return this.files.has(key) ? this.files.get(key) : null;
  }

  async setFile(scope, path, content) {
    this.files.set(`${scope.namespace}/${scope.sessionId}/${path}`, content);
  }

  async deleteFile(scope, path) {
    this.files.delete(`${scope.namespace}/${scope.sessionId}/${path}`);
  }
}

async function testStore(label, makeStore) {
  const store = makeStore();

  const fs = new GitHubFS({
    repo: "acme/website",
    namespace: `smoke-${label}`,
    store,
  });

  assert.strictEqual(fs.getStore(), store, "configured store must be used");
  assert.strictEqual(fs.getMode(), "instant");

  const sessionId = await fs.startWork();
  assert.strictEqual(fs.getMode(), "commit");
  assert.strictEqual(fs.getCurrentSessionId(), sessionId);

  await fs.writeFile("docs/notes.md", "# Notes");
  await fs.writeFile("assets/logo.bin", Buffer.from([0, 1, 2, 250]));

  const text = await fs.readFile("docs/notes.md");
  assert.strictEqual(text.toString(), "# Notes", "text round-trip");

  const binary = await fs.readFile("assets/logo.bin");
  assert.deepStrictEqual(
    Array.from(binary),
    [0, 1, 2, 250],
    "binary round-trip"
  );

  // A second instance sharing the store can resume the session
  const other = new GitHubFS({
    repo: "acme/website",
    namespace: `smoke-${label}`,
    store,
  });
  assert.strictEqual(await other.resumeWork(), sessionId, "resumeWork");
  assert.strictEqual(
    (await other.readFile("docs/notes.md")).toString(),
    "# Notes",
    "staged file visible after resume"
  );

  await fs.cancelWork();
  assert.strictEqual(fs.getMode(), "instant");

  const fresh = new GitHubFS({
    repo: "acme/website",
    namespace: `smoke-${label}`,
    store,
  });
  assert.strictEqual(
    await fresh.resumeWork(),
    null,
    "cancelWork must clear the session"
  );

  console.log(`  ok  ${label}`);
}

async function main() {
  console.log("uncommitted-changes stores");

  await testStore("memory store", () => new MemoryUncommittedChangesStore());

  await testStore(
    "default store (process memory)",
    () => getDefaultUncommittedChangesStore()
  );

  const redis = new FakeRedis();
  await testStore(
    "upstash store (injected client)",
    () => new UpstashUncommittedChangesStore({ redis, ttlSeconds: 60 })
  );
  assert.ok(redis.ttls.length > 0, "upstash store must write keys");
  assert.ok(
    redis.ttls.every((ttl) => ttl === 60),
    "every upstash key must carry the configured ttl"
  );
  assert.strictEqual(redis.data.size, 0, "upstash keys must be cleaned up");

  await testStore(
    "store reached through the GitHubFS namespace",
    () => new GitHubFS.MemoryUncommittedChangesStore()
  );

  const minimal = new MinimalStore();
  await testStore("custom store without deleteFiles", () => minimal);
  assert.strictEqual(
    minimal.files.size,
    0,
    "GitHubFS must fall back to deleteFile when deleteFiles is absent"
  );

  // Upstash is only required when the store actually needs to build a client
  assert.throws(
    () => new UpstashUncommittedChangesStore({ url: "", token: "" }),
    /needs Upstash credentials/,
    "missing credentials must fail loudly"
  );

  // GitHubFS itself must work with no store and no Upstash configuration
  const plain = new GitHubFS({ repo: "acme/website" });
  assert.strictEqual(
    plain.getStore(),
    getDefaultUncommittedChangesStore(),
    "default store is the process memory store"
  );

  console.log("\nAll store checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
