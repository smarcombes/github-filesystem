import "dotenv/config";
import { GitHubFS } from "../src";

/**
 * Example: Safe refactoring with rollback capability
 */
async function safeRefactoring() {
  const fs = new GitHubFS({
    repo: process.env.GITHUB_REPO || "owner/repo",
    namespace: "refactoring",
  });

  // Start a work session for safe experimentation
  await fs.startWork();
  console.log("Started refactoring session");

  try {
    // Read the current configuration
    const configBuffer = await fs.readFile("config.json");
    const config = JSON.parse(configBuffer.toString());

    // Make changes to the configuration
    const newConfig = {
      ...config,
      version: "2.0",
      features: {
        ...config.features,
        newFeature: true,
      },
    };

    // Write the new configuration
    await fs.writeFile("config.json", JSON.stringify(newConfig, null, 2));
    console.log("✓ Updated config.json");

    // Create a migration guide
    await fs.writeFile(
      "MIGRATION.md",
      "# Migration Guide\n\nSteps to migrate from v1 to v2..."
    );
    console.log("✓ Created MIGRATION.md");

    // Delete deprecated files
    await fs.deleteFile("old-config.json");
    console.log("✓ Deleted old-config.json");

    // Validate the changes (example validation)
    const isValid = await validateChanges(fs);

    if (isValid) {
      // Everything looks good, commit the changes
      await fs.commitWork("Refactor configuration to v2");
      console.log("\n✓ Refactoring committed successfully");
    } else {
      // Something went wrong, rollback
      await fs.cancelWork();
      console.log("\n⚠ Validation failed, changes rolled back");
    }
  } catch (error) {
    // Error occurred, rollback all changes
    await fs.cancelWork();
    console.error("\n✗ Error during refactoring, changes rolled back:", error);
    throw error;
  }
}

/**
 * Validate the changes before committing
 */
async function validateChanges(fs: GitHubFS): Promise<boolean> {
  try {
    // Read and validate the new config
    const configBuffer = await fs.readFile("config.json");
    const config = JSON.parse(configBuffer.toString());

    // Check required fields
    if (!config.version || !config.features) {
      return false;
    }

    // Check that migration guide exists
    await fs.readFile("MIGRATION.md");

    return true;
  } catch (error) {
    return false;
  }
}

safeRefactoring().catch(console.error);

