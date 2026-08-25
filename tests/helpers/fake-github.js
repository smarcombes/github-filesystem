/**
 * An in-memory stand-in for the GitHub REST API, served through a `fetch`
 * function you can hand to `new GitHubFS({ fetch })`.
 *
 * It implements only the endpoints GitHubFS uses, but it goes through the real
 * Octokit client, so the tests exercise the actual request URLs and payloads.
 * File contents are kept as Buffers, so binary files are held honestly.
 */

/**
 * @param {Record<string, string | Buffer>} initialFiles path -> contents
 * @param {{ branch?: string }} [options]
 */
function createFakeGitHub(initialFiles = {}, options = {}) {
  const branch = options.branch || "main";
  let counter = 0;
  const nextId = (kind) => `${kind}-${++counter}`;

  /** @type {Map<string, Map<string, Buffer>>} treeSha -> snapshot */
  const trees = new Map();
  /** @type {Map<string, { tree: string, parents: string[], message: string }>} */
  const commits = new Map();
  /** @type {Map<string, Buffer>} blobSha -> contents */
  const blobs = new Map();
  /** @type {Map<string, string>} branch -> commitSha */
  const refs = new Map();

  const commitLog = [];
  const requestLog = [];

  function snapshot(files) {
    const copy = new Map();
    for (const [path, content] of files) copy.set(path, content);
    return copy;
  }

  function saveTree(files) {
    const treeSha = nextId("tree");
    trees.set(treeSha, snapshot(files));
    return treeSha;
  }

  function commit(files, message, parents) {
    const treeSha = saveTree(files);
    const commitSha = nextId("commit");
    commits.set(commitSha, { tree: treeSha, parents, message });
    commitLog.push({ sha: commitSha, message, parents });
    return commitSha;
  }

  // Seed the repository with an initial commit
  const initial = new Map();
  for (const [path, content] of Object.entries(initialFiles)) {
    initial.set(path, Buffer.isBuffer(content) ? content : Buffer.from(content));
  }
  refs.set(branch, commit(initial, "Initial commit", []));

  const headFiles = (ref) => {
    const commitSha = refs.get(ref || branch);
    if (!commitSha) return null;
    return trees.get(commits.get(commitSha).tree);
  };

  const blobShaFor = (path, content) => {
    for (const [sha, existing] of blobs) {
      if (existing.equals(content)) return sha;
    }
    const sha = nextId("blob");
    blobs.set(sha, content);
    return sha;
  };

  function fileEntry(path, content) {
    return {
      type: "file",
      name: path.split("/").pop(),
      path,
      sha: blobShaFor(path, content),
      size: content.length,
      content: content.toString("base64"),
      encoding: "base64",
    };
  }

  /** Immediate children of `dir` ("" for the repository root). */
  function directoryEntries(files, dir) {
    const prefix = dir ? `${dir}/` : "";
    const seenDirs = new Set();
    const entries = [];

    for (const [path, content] of files) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.substring(prefix.length);
      if (!rest) continue;

      const slash = rest.indexOf("/");
      if (slash === -1) {
        entries.push(fileEntry(path, content));
      } else {
        const name = rest.substring(0, slash);
        if (!seenDirs.has(name)) {
          seenDirs.add(name);
          entries.push({
            type: "dir",
            name,
            path: `${prefix}${name}`,
            sha: nextId("dirsha"),
          });
        }
      }
    }

    return entries;
  }

  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const notFound = (message = "Not Found") => json(404, { message });

  /** @type {typeof globalThis.fetch} */
  async function fakeFetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = (init.method || "GET").toUpperCase();
    const path = decodeURIComponent(url.pathname);
    const body = init.body ? JSON.parse(init.body.toString()) : {};

    requestLog.push({ method, path, search: url.search, body });

    const repoPrefix = path.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!repoPrefix) return notFound(`Unhandled path: ${path}`);
    const rest = repoPrefix[3] || "";

    // ---- Contents API (instant mode) ----
    if (rest.startsWith("/contents")) {
      const filePath = rest.replace(/^\/contents\/?/, "");
      const files = headFiles(url.searchParams.get("ref"));
      if (!files) return notFound("Branch not found");

      if (method === "GET") {
        if (files.has(filePath)) {
          return json(200, fileEntry(filePath, files.get(filePath)));
        }
        const entries = directoryEntries(files, filePath);
        if (entries.length > 0) return json(200, entries);
        return notFound(`No such file or directory: ${filePath}`);
      }

      if (method === "PUT") {
        const existing = files.has(filePath);
        if (existing && !body.sha) {
          return json(409, { message: "sha is required to update a file" });
        }
        const updated = snapshot(files);
        updated.set(filePath, Buffer.from(body.content, "base64"));
        refs.set(body.branch || branch, commit(updated, body.message, [
          refs.get(body.branch || branch),
        ]));
        return json(existing ? 200 : 201, {
          content: fileEntry(filePath, updated.get(filePath)),
        });
      }

      if (method === "DELETE") {
        if (!files.has(filePath)) return notFound(`No such file: ${filePath}`);
        const updated = snapshot(files);
        updated.delete(filePath);
        refs.set(body.branch || branch, commit(updated, body.message, [
          refs.get(body.branch || branch),
        ]));
        return json(200, { commit: { sha: refs.get(body.branch || branch) } });
      }
    }

    // ---- Git data API (commit mode) ----
    if (rest.startsWith("/git/ref/heads/") && method === "GET") {
      const name = rest.replace("/git/ref/heads/", "");
      const sha = refs.get(name);
      if (!sha) return notFound(`No such ref: ${name}`);
      return json(200, { ref: `refs/heads/${name}`, object: { sha } });
    }

    if (rest.startsWith("/git/commits/") && method === "GET") {
      const sha = rest.replace("/git/commits/", "");
      const found = commits.get(sha);
      if (!found) return notFound(`No such commit: ${sha}`);
      return json(200, { sha, message: found.message, tree: { sha: found.tree } });
    }

    if (rest.startsWith("/git/trees/") && method === "GET") {
      const sha = rest.replace("/git/trees/", "");
      const files = trees.get(sha);
      if (!files) return notFound(`No such tree: ${sha}`);
      return json(200, {
        sha,
        tree: [...files].map(([filePath, content]) => ({
          path: filePath,
          mode: "100644",
          type: "blob",
          sha: blobShaFor(filePath, content),
          size: content.length,
        })),
      });
    }

    if (rest === "/git/blobs" && method === "POST") {
      const content =
        body.encoding === "base64"
          ? Buffer.from(body.content, "base64")
          : Buffer.from(body.content, "utf8");
      const sha = nextId("blob");
      blobs.set(sha, content);
      return json(201, { sha });
    }

    if (rest === "/git/trees" && method === "POST") {
      const base = body.base_tree ? trees.get(body.base_tree) : new Map();
      if (body.base_tree && !base) return notFound("No such base tree");

      const files = snapshot(base);
      for (const entry of body.tree) {
        if (entry.content !== undefined) {
          // GitHub treats inline tree content as UTF-8 text
          files.set(entry.path, Buffer.from(entry.content, "utf8"));
        } else if (entry.sha) {
          const blob = blobs.get(entry.sha);
          if (!blob) return notFound(`No such blob: ${entry.sha}`);
          files.set(entry.path, blob);
        }
      }

      return json(201, { sha: saveTree(files) });
    }

    if (rest === "/git/commits" && method === "POST") {
      const files = trees.get(body.tree);
      if (!files) return notFound(`No such tree: ${body.tree}`);
      const sha = nextId("commit");
      commits.set(sha, {
        tree: body.tree,
        parents: body.parents || [],
        message: body.message,
      });
      commitLog.push({ sha, message: body.message, parents: body.parents || [] });
      return json(201, { sha, message: body.message, tree: { sha: body.tree } });
    }

    if (rest.startsWith("/git/refs/heads/") && method === "PATCH") {
      const name = rest.replace("/git/refs/heads/", "");
      if (!commits.has(body.sha)) return notFound(`No such commit: ${body.sha}`);
      refs.set(name, body.sha);
      return json(200, { ref: `refs/heads/${name}`, object: { sha: body.sha } });
    }

    return notFound(`Unhandled ${method} ${path}`);
  }

  return {
    fetch: fakeFetch,

    /** Commit messages in the order they landed, excluding the seed commit. */
    commitMessages: () => commitLog.slice(1).map((entry) => entry.message),

    /** Every commit, including the seed one. */
    commits: () => [...commitLog],

    /** Requests seen, for asserting on API usage. */
    requests: () => [...requestLog],

    /** Current contents of a file on the branch, as a Buffer. */
    readFile: (filePath, ref) => {
      const files = headFiles(ref);
      return files && files.has(filePath) ? files.get(filePath) : null;
    },

    /** Sorted list of the paths currently on the branch. */
    paths: (ref) => [...(headFiles(ref) || new Map()).keys()].sort(),
  };
}

module.exports = { createFakeGitHub };
