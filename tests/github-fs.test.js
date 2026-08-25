const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

const {
  GitHubFS,
  MemoryUncommittedChangesStore,
} = require("../dist/index.js");
const { createFakeGitHub } = require("./helpers/fake-github.js");

/** A GitHubFS wired to a fresh fake repository. */
function setup(initialFiles = {}, config = {}) {
  const github = createFakeGitHub(initialFiles);
  const fs = new GitHubFS({
    repo: "acme/website",
    token: "test-token",
    fetch: github.fetch,
    ...config,
  });
  return { fs, github };
}

describe("configuration", () => {
  it("requires a token", () => {
    const previous = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    try {
      assert.throws(
        () => new GitHubFS({ repo: "acme/website" }),
        /GitHub token is required/
      );
    } finally {
      if (previous !== undefined) process.env.GITHUB_TOKEN = previous;
    }
  });

  it("falls back to GITHUB_TOKEN", () => {
    process.env.GITHUB_TOKEN = "from-env";
    assert.doesNotThrow(() => new GitHubFS({ repo: "acme/website" }));
    delete process.env.GITHUB_TOKEN;
  });

  it("rejects a malformed repo", () => {
    assert.throws(
      () => new GitHubFS({ repo: "not-a-repo", token: "t" }),
      /Expected "owner\/repo"/
    );
  });
});

describe("instant mode", () => {
  it("starts in instant mode", () => {
    const { fs } = setup();
    assert.equal(fs.getMode(), "instant");
    assert.equal(fs.getCurrentSessionId(), null);
  });

  it("commits every write straight away", async () => {
    const { fs, github } = setup({ "README.md": "# Acme" });

    await fs.writeFile("docs/hello.md", "# Hello");
    await fs.writeFile("docs/hello.md", "# Hello again");

    assert.equal(github.readFile("docs/hello.md").toString(), "# Hello again");
    assert.deepEqual(github.commitMessages(), [
      "Update docs/hello.md",
      "Update docs/hello.md",
    ]);
  });

  it("reads files back through the contents API", async () => {
    const { fs } = setup({ "README.md": "# Acme" });
    const content = await fs.readFile("README.md");
    assert.equal(content.toString(), "# Acme");
  });

  it("round-trips binary content", async () => {
    const { fs, github } = setup();
    const bytes = Buffer.from([0x00, 0x01, 0xfe, 0xff]);

    await fs.writeFile("assets/logo.bin", bytes);

    assert.deepEqual(github.readFile("assets/logo.bin"), bytes);
    assert.deepEqual(await fs.readFile("assets/logo.bin"), bytes);
  });

  it("lists a directory", async () => {
    const { fs } = setup({
      "docs/a.md": "a",
      "docs/b.md": "b",
      "docs/nested/c.md": "c",
    });

    const entries = await fs.readdir("docs");
    assert.deepEqual(
      entries.map((entry) => `${entry.name}:${entry.type}`).sort(),
      ["a.md:file", "b.md:file", "nested:dir"]
    );
  });

  it("deletes a file", async () => {
    const { fs, github } = setup({ "old.txt": "bye" });

    await fs.deleteFile("old.txt");

    assert.equal(github.readFile("old.txt"), null);
    assert.deepEqual(github.commitMessages(), ["Delete old.txt"]);
  });

  it("reports existence with exists/stat", async () => {
    const { fs } = setup({ "README.md": "# Acme" });

    assert.equal(await fs.exists("README.md"), true);
    assert.equal(await fs.exists("nope.md"), false);

    const stats = await fs.stat("README.md");
    assert.equal(stats.isFile(), true);
    assert.equal(stats.isDirectory(), false);
    assert.equal(stats.size, 6);
  });

  it("appends, copies and renames", async () => {
    const { fs, github } = setup({ "notes.md": "one" });

    await fs.appendFile("notes.md", "-two");
    assert.equal(github.readFile("notes.md").toString(), "one-two");

    await fs.copyFile("notes.md", "copy.md");
    assert.equal(github.readFile("copy.md").toString(), "one-two");

    await fs.rename("copy.md", "moved.md");
    assert.equal(github.readFile("copy.md"), null);
    assert.equal(github.readFile("moved.md").toString(), "one-two");
  });

  it("creates a directory with a .gitkeep", async () => {
    const { fs, github } = setup();
    await fs.mkdir("empty/dir", { recursive: true });
    assert.equal(github.readFile("empty/dir/.gitkeep").toString(), "");
  });
});

describe("commit mode", () => {
  it("stages changes and lands them as one commit", async () => {
    const { fs, github } = setup({ "README.md": "# Acme" });

    const sessionId = await fs.startWork();
    assert.equal(fs.getMode(), "commit");
    assert.equal(fs.getCurrentSessionId(), sessionId);

    await fs.writeFile("docs/a.md", "First");
    await fs.writeFile("docs/b.md", "Second");

    // Nothing has reached GitHub yet
    assert.deepEqual(github.commitMessages(), []);
    assert.deepEqual(github.paths(), ["README.md"]);

    await fs.commitWork("Add docs");

    assert.deepEqual(github.commitMessages(), ["Add docs"]);
    assert.deepEqual(github.paths(), ["README.md", "docs/a.md", "docs/b.md"]);
    assert.equal(fs.getMode(), "instant");
    assert.equal(fs.getCurrentSessionId(), null);
  });

  it("reads the staged version of a file", async () => {
    const { fs } = setup({ "README.md": "# Acme" });

    await fs.startWork();
    await fs.writeFile("README.md", "# Staged");

    assert.equal((await fs.readFile("README.md")).toString(), "# Staged");

    await fs.cancelWork();
    assert.equal((await fs.readFile("README.md")).toString(), "# Acme");
  });

  it("commits binary files without corrupting them", async () => {
    const { fs, github } = setup();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);

    await fs.startWork();
    await fs.writeFile("assets/logo.png", bytes);
    await fs.commitWork("Add logo");

    assert.deepEqual(github.readFile("assets/logo.png"), bytes);
  });

  it("applies deletions in the single commit", async () => {
    const { fs, github } = setup({
      "keep.md": "keep",
      "drop.md": "drop",
      "docs/nested.md": "nested",
    });

    await fs.startWork();
    await fs.deleteFile("drop.md");
    await fs.writeFile("keep.md", "kept and edited");
    await fs.commitWork("Prune and edit");

    assert.deepEqual(github.paths(), ["docs/nested.md", "keep.md"]);
    assert.equal(github.readFile("keep.md").toString(), "kept and edited");
    assert.deepEqual(github.commitMessages(), ["Prune and edit"]);
  });

  it("hides deleted files from reads and listings", async () => {
    const { fs } = setup({ "docs/a.md": "a", "docs/b.md": "b" });

    await fs.startWork();
    await fs.deleteFile("docs/a.md");

    await assert.rejects(() => fs.readFile("docs/a.md"), /File not found/);

    const entries = await fs.readdir("docs");
    assert.deepEqual(entries.map((entry) => entry.name), ["b.md"]);
  });

  it("shows staged additions in listings", async () => {
    const { fs } = setup({ "docs/a.md": "a" });

    await fs.startWork();
    await fs.writeFile("docs/new.md", "new");

    const entries = await fs.readdir("docs");
    assert.deepEqual(
      entries.map((entry) => entry.name).sort(),
      ["a.md", "new.md"]
    );
  });

  it("discards everything on cancelWork", async () => {
    const { fs, github } = setup({ "README.md": "# Acme" });

    await fs.startWork();
    await fs.writeFile("temp.md", "temporary");
    await fs.cancelWork();

    assert.deepEqual(github.commitMessages(), []);
    assert.deepEqual(github.paths(), ["README.md"]);
    assert.equal(fs.getMode(), "instant");
  });

  it("refuses to start twice, or to commit outside commit mode", async () => {
    const { fs } = setup();

    await assert.rejects(() => fs.commitWork("nope"), /Not in commit mode/);
    await assert.rejects(() => fs.cancelWork(), /Not in commit mode/);

    await fs.startWork();
    await assert.rejects(() => fs.startWork(), /Already in commit mode/);
    await fs.cancelWork();
  });

  it("empties the store once the commit lands", async () => {
    const store = new MemoryUncommittedChangesStore();
    const { fs } = setup({ "README.md": "# Acme" }, { store });

    await fs.startWork();
    await fs.writeFile("docs/a.md", "a");
    await fs.commitWork("Add a");

    assert.equal(await store.getSession("default"), null);
  });
});

describe("resuming work", () => {
  it("resumes a session started by another instance sharing the store", async () => {
    const github = createFakeGitHub({ "README.md": "# Acme" });
    const store = new MemoryUncommittedChangesStore();
    const config = {
      repo: "acme/website",
      token: "test-token",
      namespace: "docs-bot",
      fetch: github.fetch,
      store,
    };

    const first = new GitHubFS(config);
    const sessionId = await first.startWork();
    await first.writeFile("docs/draft.md", "half done");

    const second = new GitHubFS(config);
    assert.equal(await second.resumeWork(), sessionId);
    assert.equal(
      (await second.readFile("docs/draft.md")).toString(),
      "half done"
    );

    await second.writeFile("docs/draft.md", "done");
    await second.commitWork("Finish the draft");

    assert.equal(github.readFile("docs/draft.md").toString(), "done");
  });

  it("returns null when there is nothing to resume", async () => {
    const { fs } = setup({}, { store: new MemoryUncommittedChangesStore() });
    assert.equal(await fs.resumeWork(), null);
    assert.equal(fs.getMode(), "instant");
  });

  it("keeps namespaces apart", async () => {
    const github = createFakeGitHub();
    const store = new MemoryUncommittedChangesStore();
    const base = { repo: "acme/website", token: "t", fetch: github.fetch, store };

    const docs = new GitHubFS({ ...base, namespace: "docs" });
    await docs.startWork();

    const marketing = new GitHubFS({ ...base, namespace: "marketing" });
    assert.equal(await marketing.resumeWork(), null);

    await docs.cancelWork();
  });
});

describe("unsupported operations", () => {
  it("throws on synchronous methods", () => {
    const { fs } = setup();
    for (const method of [
      "readFileSync",
      "writeFileSync",
      "readdirSync",
      "statSync",
      "mkdirSync",
      "unlinkSync",
      "rmdirSync",
      "existsSync",
    ]) {
      assert.throws(() => fs[method](), /not supported/, method);
    }
  });
});
