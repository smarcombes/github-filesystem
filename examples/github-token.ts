import "dotenv/config";
import { GitHubFS } from "../src";

/**
 * The three ways to give GitHubFS a GitHub token.
 *
 * See the README ("Getting a GitHub token") for how to create each credential.
 */

// A. Fine-grained PAT (or classic PAT) in the environment. GitHubFS reads
//    GITHUB_TOKEN when no `token` is configured.
function fromEnvironment() {
  return new GitHubFS({ repo: "acme/website" });
}

// B. The same PAT, passed explicitly. Use this when the token comes from a
//    secret manager, a database, or a per-tenant setting.
function fromSecretManager(token: string) {
  return new GitHubFS({ repo: "acme/website", token });
}

// C. Vercel Connect: a short-lived token minted at request time, so no GitHub
//    credential is ever stored in your environment.
//
//    Set up (once, from your linked Vercel project):
//      npm install @vercel/connect
//      vercel link
//      vercel connect create github --name acme-github
//      vercel env pull   # writes VERCEL_OIDC_TOKEN into .env.local
async function fromVercelConnect() {
  // Typed locally so this file compiles whether or not @vercel/connect is installed
  const { getToken } = require("@vercel/connect") as {
    getToken: (
      connector: string,
      options?: {
        subject?: { type: "app" } | { type: "user"; id: string };
        installationId?: string;
        scopes?: string[];
      }
    ) => Promise<string>;
  };

  // App-subject tokens act as the connector itself and need no user consent
  const token = await getToken("github/acme-github", {
    subject: { type: "app" },
  });

  return new GitHubFS({ repo: "acme/website", token });
}

/**
 * Connect tokens are short-lived, so build the client per request instead of
 * keeping one around. `getToken` caches and refreshes in-process, so this stays
 * cheap.
 */
async function handleRequest(filePath: string) {
  const fs = await fromVercelConnect();
  return (await fs.readFile(filePath)).toString();
}

async function main() {
  const fs = fromEnvironment();
  const readme = await fs.readFile("README.md");
  console.log(`README.md is ${readme.length} bytes`);

  void fromSecretManager;
  void handleRequest;
}

main().catch(console.error);
