import "dotenv/config";
import { GitHubFS, FSMode } from "../src";

/**
 * Complete demonstration of all GitHubFS features
 */
async function completeDemo() {
  console.log("🚀 GitHubFS Complete Demo\n");

  // Initialize (GITHUB_TOKEN read from the environment, changes staged in memory)
  const fs = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "demo",
    branch: "main",
  });

  // ==================== INSTANT MODE ====================
  console.log("📝 INSTANT MODE DEMO");
  console.log("Current mode:", fs.getMode());
  console.log("Session ID:", fs.getCurrentSessionId() || "N/A");

  try {
    // Write a file
    console.log("\n1. Writing file in instant mode...");
    await fs.writeFile("demo/instant.txt", "This writes directly to GitHub");
    console.log("   ✓ File written (commit created)");

    // Read the file
    console.log("\n2. Reading file...");
    const content = await fs.readFile("demo/instant.txt");
    console.log("   ✓ Content:", content.toString());

    // Create directory
    console.log("\n3. Creating directory...");
    await fs.mkdir("demo/subdir", { recursive: true });
    console.log("   ✓ Directory created");

    // List directory
    console.log("\n4. Listing directory contents...");
    const entries = await fs.readdir("demo");
    console.log("   ✓ Found", entries.length, "entries:");
    entries.forEach((entry) => {
      console.log(`     - ${entry.name} (${entry.type})`);
    });
  } catch (error) {
    console.log("   ⚠ Instant mode operations skipped:", error);
  }

  // ==================== COMMIT MODE ====================
  console.log("\n\n📦 COMMIT MODE DEMO");

  // Start work session
  console.log("\n1. Starting work session...");
  const sessionId = await fs.startWork();
  console.log("   ✓ Session started:", sessionId);
  console.log("   Current mode:", fs.getMode());
  console.log("   Session ID:", fs.getCurrentSessionId());

  // Write multiple files
  console.log("\n2. Writing multiple files (staged in the store)...");
  await fs.writeFile("demo/commit1.txt", "First file");
  await fs.writeFile("demo/commit2.txt", "Second file");
  await fs.writeFile("demo/commit3.txt", "Third file");
  console.log("   ✓ 3 files staged");

  // Read a staged file
  console.log("\n3. Reading staged file...");
  const staged = await fs.readFile("demo/commit1.txt");
  console.log("   ✓ Content:", staged.toString());

  // Create nested directory
  console.log("\n4. Creating nested directory...");
  await fs.mkdir("demo/deep/nested/path", { recursive: true });
  console.log("   ✓ Nested directory created");

  // Write file in nested directory
  await fs.writeFile("demo/deep/nested/path/file.txt", "Deep file");
  console.log("   ✓ File written in nested directory");

  // Delete a file
  console.log("\n5. Deleting a file...");
  await fs.deleteFile("demo/commit3.txt");
  console.log("   ✓ File deletion staged");

  // List directory (shows staged changes)
  console.log("\n6. Listing directory (with staged changes)...");
  const stagedEntries = await fs.readdir("demo");
  console.log("   ✓ Found", stagedEntries.length, "entries (including staged):");
  stagedEntries.forEach((entry) => {
    console.log(`     - ${entry.name} (${entry.type})`);
  });

  // Commit all changes
  console.log("\n7. Committing all changes...");
  await fs.commitWork("Demo: Add multiple files and directories");
  console.log("   ✓ All changes committed");
  console.log("   Current mode:", fs.getMode());
  console.log("   Session ID:", fs.getCurrentSessionId() || "N/A");

  // ==================== RESUME WORK ====================
  console.log("\n\n🔄 RESUME WORK DEMO");

  // Start a new session
  console.log("\n1. Starting new session...");
  const newSessionId = await fs.startWork();
  console.log("   ✓ New session:", newSessionId);

  // Make some changes
  console.log("\n2. Making changes...");
  await fs.writeFile("demo/resume-test.txt", "Work in progress");
  await fs.writeFile("demo/draft.txt", "Draft content");
  console.log("   ✓ Changes staged");

  // In a real scenario, the application would be restarted here
  // For demo purposes, we'll simulate this by creating a new GitHubFS instance
  console.log("\n3. Simulating application restart...");
  console.log("   (Creating new GitHubFS instance)");
  console.log("   Note: Original instance still has uncommitted session");
  
  const fs2 = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "demo",
    branch: "main",
  });

  // Try to resume
  console.log("\n4. Resuming work with new instance...");
  const resumedId = await fs2.resumeWork();
  if (resumedId) {
    console.log("   ✓ Resumed session:", resumedId);
    console.log("   Current mode:", fs2.getMode());

    // Continue working
    console.log("\n5. Continuing work...");
    const draft = await fs2.readFile("demo/draft.txt");
    console.log("   ✓ Read draft:", draft.toString());

    await fs2.writeFile("demo/draft.txt", "Final content");
    await fs2.writeFile("demo/final.txt", "Completed!");
    console.log("   ✓ Made additional changes");

    // Commit
    console.log("\n6. Committing resumed work...");
    await fs2.commitWork("Demo: Complete resumed work");
    console.log("   ✓ Committed");
    
    // Clean up the original fs instance that still has an uncommitted session
    console.log("\n7. Cleaning up original instance...");
    await fs.cancelWork();
    console.log("   ✓ Original session cancelled");
  } else {
    console.log("   ⚠ No session to resume");
    // Still need to clean up the original fs instance
    await fs.cancelWork();
  }

  // ==================== CANCEL WORK ====================
  console.log("\n\n❌ CANCEL WORK DEMO");

  // Use a fresh instance to avoid conflicts
  const fs3 = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "demo-cancel", // Use different namespace to avoid conflicts
    branch: "main",
  });

  console.log("\n1. Starting session...");
  await fs3.startWork();
  console.log("   ✓ Session started");

  console.log("\n2. Making temporary changes...");
  await fs3.writeFile("demo/temp1.txt", "Temporary");
  await fs3.writeFile("demo/temp2.txt", "Will be cancelled");
  console.log("   ✓ Changes staged");

  console.log("\n3. Cancelling work...");
  await fs3.cancelWork();
  console.log("   ✓ Work cancelled (changes discarded)");
  console.log("   Current mode:", fs3.getMode());

  // ==================== ERROR HANDLING ====================
  console.log("\n\n⚠️  ERROR HANDLING DEMO");

  try {
    console.log("\n1. Trying to read non-existent file...");
    await fs.readFile("demo/does-not-exist.txt");
  } catch (error: any) {
    console.log("   ✓ Error caught:", error.message);
  }

  try {
    console.log("\n2. Trying to start work while already in commit mode...");
    await fs.startWork();
    await fs.startWork(); // This should fail
  } catch (error: any) {
    console.log("   ✓ Error caught:", error.message);
    await fs.cancelWork(); // Clean up
  }

  try {
    console.log("\n3. Trying to commit without starting work...");
    await fs.commitWork("This should fail");
  } catch (error: any) {
    console.log("   ✓ Error caught:", error.message);
  }

  // ==================== ADVANCED FEATURES ====================
  console.log("\n\n🔧 ADVANCED FEATURES DEMO");

  console.log("\n1. Working with binary data...");
  await fs.startWork();
  const binaryData = Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f]); // "Hello"
  await fs.writeFile("demo/binary.bin", binaryData);
  const readBinary = await fs.readFile("demo/binary.bin");
  console.log("   ✓ Binary data:", readBinary.toString());
  await fs.commitWork("Demo: Add binary file");

  console.log("\n2. Working with JSON...");
  await fs.startWork();
  const jsonData = { name: "GitHubFS", version: "1.0.0", features: ["instant", "commit"] };
  await fs.writeFile("demo/data.json", JSON.stringify(jsonData, null, 2));
  const readJson = await fs.readFile("demo/data.json");
  const parsed = JSON.parse(readJson.toString());
  console.log("   ✓ JSON data:", parsed);
  await fs.commitWork("Demo: Add JSON file");

  console.log("\n3. Batch operations...");
  await fs.startWork();
  const files = ["file1.txt", "file2.txt", "file3.txt", "file4.txt", "file5.txt"];
  for (let i = 0; i < files.length; i++) {
    await fs.writeFile(`demo/batch/${files[i]}`, `Content ${i + 1}`);
  }
  console.log(`   ✓ Created ${files.length} files in one commit`);
  await fs.commitWork(`Demo: Batch create ${files.length} files`);

  console.log("\n\n✅ Demo completed successfully!");
}

// Run the demo
if (require.main === module) {
  completeDemo().catch((error) => {
    console.error("\n❌ Demo failed:", error);
    process.exit(1);
  });
}

export { completeDemo };

