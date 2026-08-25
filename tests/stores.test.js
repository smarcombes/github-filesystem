const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const {
  GitHubFS,
  MemoryUncommittedChangesStore,
  UpstashUncommittedChangesStore,
  getDefaultUncommittedChangesStore,
  encodeStagedFileContent,
  decodeStagedFileContent,
} = require("../dist/index.js");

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
    const key = this.key(scope, path);
    return this.files.has(key) ? this.files.get(key) : null;
  }

  async setFile(scope, path, content) {
    this.files.set(this.key(scope, path), content);
  }

  async deleteFile(scope, path) {
    this.files.delete(this.key(scope, path));
  }

  key(scope, path) {
    return `${scope.namespace}/${scope.sessionId}/${path}`;
  }
}

/**
 * The same behaviour every store must provide. Only store-backed operations are
 * used here, so no GitHub request is made.
 */
function itBehavesLikeAStore(label, makeStore) {
  describe(label, () => {
    const config = (store, namespace) => ({
      repo: "acme/website",
      token: "test-token",
      namespace,
      store,
    });

    it("is the store GitHubFS uses", () => {
      const store = makeStore();
      const fs = new GitHubFS(config(store, `${label}-used`));
      assert.equal(fs.getStore(), store);
    });

    it("round-trips text and binary content", async () => {
      const store = makeStore();
      const fs = new GitHubFS(config(store, `${label}-roundtrip`));

      await fs.startWork();
      await fs.writeFile("docs/notes.md", "# Notes");
      await fs.writeFile("assets/logo.bin", Buffer.from([0, 1, 2, 250]));

      assert.equal((await fs.readFile("docs/notes.md")).toString(), "# Notes");
      assert.deepEqual(
        await fs.readFile("assets/logo.bin"),
        Buffer.from([0, 1, 2, 250])
      );

      await fs.cancelWork();
    });

    it("lets another instance resume the session", async () => {
      const store = makeStore();
      const namespace = `${label}-resume`;

      const first = new GitHubFS(config(store, namespace));
      const sessionId = await first.startWork();
      await first.writeFile("docs/draft.md", "half done");

      const second = new GitHubFS(config(store, namespace));
      assert.equal(await second.resumeWork(), sessionId);
      assert.equal(
        (await second.readFile("docs/draft.md")).toString(),
        "half done"
      );

      await second.cancelWork();
    });

    it("has nothing left to resume after cancelWork", async () => {
      const store = makeStore();
      const namespace = `${label}-cleanup`;

      const fs = new GitHubFS(config(store, namespace));
      await fs.startWork();
      await fs.writeFile("docs/temp.md", "temporary");
      await fs.cancelWork();

      const fresh = new GitHubFS(config(store, namespace));
      assert.equal(await fresh.resumeWork(), null);
    });
  });
}

describe("store contract", () => {
  itBehavesLikeAStore("memory store", () => new MemoryUncommittedChangesStore());

  itBehavesLikeAStore("default process store", () =>
    getDefaultUncommittedChangesStore()
  );

  itBehavesLikeAStore(
    "upstash store",
    () => new UpstashUncommittedChangesStore({ redis: new FakeRedis() })
  );

  itBehavesLikeAStore("namespaced class export", () =>
    new GitHubFS.MemoryUncommittedChangesStore()
  );

  itBehavesLikeAStore("custom store without deleteFiles", () =>
    new MinimalStore()
  );
});

describe("default store", () => {
  it("is used when no store is configured", () => {
    const fs = new GitHubFS({ repo: "acme/website", token: "t" });
    assert.equal(fs.getStore(), getDefaultUncommittedChangesStore());
  });

  it("is shared by every instance in the process", () => {
    assert.equal(
      getDefaultUncommittedChangesStore(),
      getDefaultUncommittedChangesStore()
    );
  });

  it("keeps isolated stores separate", async () => {
    const isolated = new MemoryUncommittedChangesStore();
    const fs = new GitHubFS({
      repo: "acme/website",
      token: "t",
      namespace: "isolation",
      store: isolated,
    });

    await fs.startWork();
    assert.equal(
      await getDefaultUncommittedChangesStore().getSession("isolation"),
      null
    );

    await fs.cancelWork();
  });
});

describe("memory store", () => {
  it("copies buffers instead of aliasing them", async () => {
    const store = new MemoryUncommittedChangesStore();
    const scope = { namespace: "n", sessionId: "s" };
    const original = Buffer.from([1, 2, 3]);

    await store.setFile(scope, "file.bin", original);
    original[0] = 99;

    assert.deepEqual(await store.getFile(scope, "file.bin"), Buffer.from([1, 2, 3]));
  });

  it("returns null for unknown files and sessions", async () => {
    const store = new MemoryUncommittedChangesStore();
    assert.equal(await store.getSession("nope"), null);
    assert.equal(
      await store.getFile({ namespace: "n", sessionId: "s" }, "nope"),
      null
    );
  });

  it("clear() drops everything", async () => {
    const store = new MemoryUncommittedChangesStore();
    await store.setSession("n", {
      id: "s",
      createdAt: 1,
      modifiedFiles: [],
      deletedFiles: [],
    });

    store.clear();
    assert.equal(await store.getSession("n"), null);
  });
});

describe("upstash store", () => {
  const scope = { namespace: "docs", sessionId: "session-1" };

  it("expires every key with the configured ttl", async () => {
    const redis = new FakeRedis();
    const store = new UpstashUncommittedChangesStore({ redis, ttlSeconds: 60 });

    await store.setSession("docs", {
      id: "session-1",
      createdAt: 1,
      modifiedFiles: [],
      deletedFiles: [],
    });
    await store.setFile(scope, "a.md", "a");

    assert.equal(redis.ttls.length, 2);
    assert.ok(redis.ttls.every((ttl) => ttl === 60));
  });

  it("namespaces keys with the prefix", async () => {
    const redis = new FakeRedis();
    const store = new UpstashUncommittedChangesStore({
      redis,
      keyPrefix: "custom://",
    });

    await store.setFile(scope, "docs/a.md", "a");

    assert.deepEqual(
      [...redis.data.keys()],
      ["custom://docs/session-1/docs/a.md"]
    );
  });

  it("accepts session metadata that comes back as a JSON string", async () => {
    const redis = new FakeRedis();
    const store = new UpstashUncommittedChangesStore({ redis });
    const session = {
      id: "session-1",
      createdAt: 1,
      modifiedFiles: ["a.md"],
      deletedFiles: [],
    };

    redis.data.set("github-fs://docs/session", JSON.stringify(session));

    assert.deepEqual(await store.getSession("docs"), session);
  });

  it("deletes staged files in one call", async () => {
    const redis = new FakeRedis();
    const store = new UpstashUncommittedChangesStore({ redis });

    await store.setFile(scope, "a.md", "a");
    await store.setFile(scope, "b.md", "b");
    await store.deleteFiles(scope, ["a.md", "b.md"]);

    assert.equal(redis.data.size, 0);
  });

  it("explains what is missing without credentials", () => {
    assert.throws(
      () => new UpstashUncommittedChangesStore({ url: "", token: "" }),
      /needs Upstash credentials/
    );
  });
});

describe("content encoding helpers", () => {
  it("round-trips text", () => {
    assert.equal(decodeStagedFileContent(encodeStagedFileContent("hi")), "hi");
  });

  it("round-trips binary", () => {
    const bytes = Buffer.from([0, 255, 12]);
    assert.deepEqual(decodeStagedFileContent(encodeStagedFileContent(bytes)), bytes);
  });

  it("treats unprefixed values as text", () => {
    assert.equal(decodeStagedFileContent("legacy value"), "legacy value");
  });
});
