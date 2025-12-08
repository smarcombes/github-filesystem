import "dotenv/config";
import { GitHubFS } from "../src";

/**
 * Example: Batch update multiple files in a single commit
 */
async function batchUpdateFiles() {
  const fs = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "batch-updates",
  });

  // Start a work session
  await fs.startWork();
  console.log("Started batch update session");

  // Update copyright year in multiple files
  const filesToUpdate = [
    "README.md",
    "LICENSE",
    "docs/guide.md",
    "src/index.ts",
  ];

  let updatedCount = 0;

  for (const filePath of filesToUpdate) {
    try {
      // Read the file
      const content = await fs.readFile(filePath);
      const text = content.toString();

      // Replace copyright year
      const updated = text.replace(/Copyright \d{4}/g, "Copyright 2024");

      // Only write if changed
      if (updated !== text) {
        await fs.writeFile(filePath, updated);
        updatedCount++;
        console.log(`✓ Updated ${filePath}`);
      }
    } catch (error) {
      console.log(`⚠ Skipped ${filePath}: ${error}`);
    }
  }

  // Commit all changes in a single commit
  if (updatedCount > 0) {
    await fs.commitWork(`Update copyright year in ${updatedCount} files`);
    console.log(`\n✓ Committed ${updatedCount} file updates`);
  } else {
    await fs.cancelWork();
    console.log("\nNo files needed updating");
  }
}

batchUpdateFiles().catch(console.error);

