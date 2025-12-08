import "dotenv/config";
import { GitHubFS } from "../src";

/**
 * Example showing Node.js fs-compatible API usage
 * GitHubFS can be used as a drop-in replacement for fs.promises
 */
async function main() {
  // Initialize GitHubFS (credentials loaded from environment variables)
  const fs = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "fs-api-example",
    branch: "main",
  });

  console.log("=== fs.promises Compatible API ===\n");

  // writeFile - write a file
  await fs.writeFile("hello.txt", "Hello, World!");
  console.log("✓ writeFile: Created hello.txt");

  // readFile - read a file
  const content = await fs.readFile("hello.txt");
  console.log("✓ readFile:", content.toString());

  // stat - get file stats
  const stats = await fs.stat("hello.txt");
  console.log("✓ stat: isFile =", stats.isFile(), ", size =", stats.size);

  // exists - check if file exists
  const exists = await fs.exists("hello.txt");
  console.log("✓ exists:", exists);

  // mkdir - create directory
  await fs.mkdir("test-dir", { recursive: true });
  console.log("✓ mkdir: Created test-dir");

  // writeFile in subdirectory
  await fs.writeFile("test-dir/nested.txt", "Nested file content");
  console.log("✓ writeFile: Created test-dir/nested.txt");

  // readdir - list directory contents
  const files = await fs.readdir("");
  console.log("✓ readdir: Root contains", files.length, "items");

  // appendFile - append to file
  await fs.appendFile("hello.txt", "\nAppended line");
  console.log("✓ appendFile: Appended to hello.txt");

  // copyFile - copy a file
  await fs.copyFile("hello.txt", "hello-copy.txt");
  console.log("✓ copyFile: Copied hello.txt to hello-copy.txt");

  // rename - rename/move a file
  await fs.rename("hello-copy.txt", "hello-renamed.txt");
  console.log("✓ rename: Renamed hello-copy.txt to hello-renamed.txt");

  // unlink - delete a file
  await fs.unlink("hello-renamed.txt");
  console.log("✓ unlink: Deleted hello-renamed.txt");

  console.log("\n=== Callback-based API ===\n");

  // readFile with callback
  fs.readFileCallback("hello.txt", (err, data) => {
    if (err) {
      console.error("✗ readFileCallback error:", err);
    } else {
      console.log("✓ readFileCallback:", data?.toString().substring(0, 20) + "...");
    }
  });

  // Wait a bit for callback to complete
  await new Promise((resolve) => setTimeout(resolve, 1000));

  // writeFile with callback
  await new Promise<void>((resolve, reject) => {
    fs.writeFileCallback("callback-test.txt", "Created via callback", (err) => {
      if (err) {
        console.error("✗ writeFileCallback error:", err);
        reject(err);
      } else {
        console.log("✓ writeFileCallback: Created callback-test.txt");
        resolve();
      }
    });
  });

  // readdir with callback
  await new Promise<void>((resolve, reject) => {
    fs.readdirCallback("", (err, files) => {
      if (err) {
        console.error("✗ readdirCallback error:", err);
        reject(err);
      } else {
        console.log("✓ readdirCallback: Found", files?.length, "items");
        resolve();
      }
    });
  });

  // stat with callback
  await new Promise<void>((resolve, reject) => {
    fs.statCallback("hello.txt", (err, stats) => {
      if (err) {
        console.error("✗ statCallback error:", err);
        reject(err);
      } else {
        console.log("✓ statCallback: isFile =", stats?.isFile());
        resolve();
      }
    });
  });

  console.log("\n=== Commit Mode (GitHubFS-specific) ===\n");

  // Start a work session for batching changes
  const sessionId = await fs.startWork();
  console.log(`✓ Started work session: ${sessionId}`);

  // Make multiple changes (staged in KV, not yet on GitHub)
  await fs.writeFile("batch1.txt", "First file");
  await fs.writeFile("batch2.txt", "Second file");
  await fs.writeFile("batch3.txt", "Third file");
  console.log("✓ Created 3 files in commit mode (staged)");

  // All fs-compatible methods work in commit mode too
  const batch1Stats = await fs.stat("batch1.txt");
  console.log("✓ stat works in commit mode: size =", batch1Stats.size);

  const batch1Exists = await fs.exists("batch1.txt");
  console.log("✓ exists works in commit mode:", batch1Exists);

  // Commit all changes at once
  await fs.commitWork("Add batch files via fs-compatible API");
  console.log("✓ All changes committed to GitHub in a single commit");

  console.log("\n=== Cleanup ===\n");

  // rm - remove file or directory
  await fs.rm("test-dir", { recursive: true });
  console.log("✓ rm: Removed test-dir recursively");

  await fs.rm("callback-test.txt");
  console.log("✓ rm: Removed callback-test.txt");

  // rmdir - remove directory (alias for rm)
  await fs.mkdir("temp-dir", { recursive: true });
  await fs.rmdir("temp-dir", { recursive: true });
  console.log("✓ rmdir: Created and removed temp-dir");

  console.log("\n=== Synchronous API (Not Supported) ===\n");

  try {
    fs.readFileSync();
  } catch (error: any) {
    console.log("✓ readFileSync throws:", error.message);
  }

  try {
    fs.writeFileSync();
  } catch (error: any) {
    console.log("✓ writeFileSync throws:", error.message);
  }

  console.log("\n✅ All fs-compatible API examples completed!");
}

// Run the example
main().catch(console.error);

