import "dotenv/config";
import { GitHubFS } from "../src";

/**
 * Basic usage example for GitHubFS
 */
async function main() {
  // GITHUB_TOKEN is read from the environment, and uncommitted changes are
  // staged in memory: no other service is needed.
  const fs = new GitHubFS({
    repo: "owner/repo-name",
    namespace: "example-project",
    branch: "main",
  });

  console.log("=== Instant Mode Example ===");
  
  // Write a file directly to GitHub
  await fs.writeFile("test.txt", "Hello from GitHubFS!");
  console.log("✓ File written to GitHub");

  // Read the file back
  const content = await fs.readFile("test.txt");
  console.log("✓ File content:", content.toString());

  // List directory contents
  const entries = await fs.readdir("");
  console.log("✓ Repository contents:");
  entries.forEach((entry) => {
    console.log(`  - ${entry.name} (${entry.type})`);
  });

  console.log("\n=== Commit Mode Example ===");

  // Start a work session
  const sessionId = await fs.startWork();
  console.log(`✓ Started work session: ${sessionId}`);

  // Make multiple changes
  await fs.writeFile("file1.txt", "Content 1");
  await fs.writeFile("file2.txt", "Content 2");
  await fs.mkdir("new-folder", { recursive: true });
  console.log("✓ Made multiple changes (staged in the store)");

  // Read a staged file
  const staged = await fs.readFile("file1.txt");
  console.log("✓ Read staged file:", staged.toString());

  // Commit all changes
  await fs.commitWork("Add multiple files via GitHubFS");
  console.log("✓ All changes committed to GitHub");

  console.log("\n=== Resume Work Example ===");

  // Start a new session
  await fs.startWork();
  await fs.writeFile("draft.txt", "Work in progress...");
  console.log("✓ Started new session with draft file");

  // Simulate resuming later
  const resumedId = await fs.resumeWork();
  if (resumedId) {
    console.log(`✓ Resumed work session: ${resumedId}`);
    
    // Continue working
    await fs.writeFile("draft.txt", "Work completed!");
    await fs.commitWork("Complete the draft");
    console.log("✓ Completed and committed");
  }
}

// Run the example
main().catch(console.error);

