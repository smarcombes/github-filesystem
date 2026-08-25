import type { WorkSessionData } from "../types";
import {
  StagedFileContent,
  UncommittedChangesScope,
  UncommittedChangesStore,
  decodeStagedFileContent,
  encodeStagedFileContent,
} from "./UncommittedChangesStore";

/**
 * The subset of `@upstash/redis` (or any Redis client) that this store needs.
 *
 * Declaring it structurally keeps `@upstash/redis` out of the required
 * dependency graph: an `Upstash` `Redis` instance satisfies it as-is.
 */
export interface RedisLikeClient {
  get<TData = unknown>(key: string): Promise<TData | null>;
  set(key: string, value: any, options?: { ex: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface UpstashUncommittedChangesStoreOptions {
  /**
   * An already configured client (for example `new Redis({ url, token })` or
   * `Redis.fromEnv()`). When omitted, a client is created from `url`/`token` or
   * from the environment, which requires `@upstash/redis` to be installed.
   */
  redis?: RedisLikeClient;
  /** Upstash REST URL. Defaults to `UPSTASH_REDIS_REST_URL` / `KV_REST_API_URL`. */
  url?: string;
  /** Upstash REST token. Defaults to `UPSTASH_REDIS_REST_TOKEN` / `KV_REST_API_TOKEN`. */
  token?: string;
  /** Expiry applied to every key, in seconds. Defaults to 30 days. */
  ttlSeconds?: number;
  /** Prefix for every key written by this store. Defaults to `github-fs://`. */
  keyPrefix?: string;
}

const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_KEY_PREFIX = "github-fs://";

/**
 * Stores uncommitted changes in Upstash Redis (Upstash KV).
 *
 * Use it when work sessions must outlive the current process: serverless
 * functions, multiple workers, or a job that resumes hours later.
 *
 * `@upstash/redis` is an optional peer dependency. Install it, or pass any
 * compatible client through the `redis` option.
 *
 * ```ts
 * const store = new UpstashUncommittedChangesStore(); // reads env vars
 * const fs = new GitHubFS({ repo: "owner/repo", store });
 * ```
 */
export class UpstashUncommittedChangesStore
  implements UncommittedChangesStore
{
  private readonly redis: RedisLikeClient;
  private readonly ttlSeconds: number;
  private readonly keyPrefix: string;

  constructor(options: UpstashUncommittedChangesStoreOptions = {}) {
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.redis = options.redis ?? createRedisClient(options);
  }

  async getSession(namespace: string): Promise<WorkSessionData | null> {
    const value = await this.redis.get<WorkSessionData | string>(
      this.sessionKey(namespace)
    );
    if (value === null || value === undefined) return null;

    return typeof value === "string"
      ? (JSON.parse(value) as WorkSessionData)
      : value;
  }

  async setSession(
    namespace: string,
    session: WorkSessionData
  ): Promise<void> {
    await this.redis.set(this.sessionKey(namespace), session, {
      ex: this.ttlSeconds,
    });
  }

  async deleteSession(namespace: string): Promise<void> {
    await this.redis.del(this.sessionKey(namespace));
  }

  async getFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<StagedFileContent | null> {
    const value = await this.redis.get<string>(this.fileKey(scope, path));
    if (value === null || value === undefined) return null;
    return decodeStagedFileContent(value);
  }

  async setFile(
    scope: UncommittedChangesScope,
    path: string,
    content: StagedFileContent
  ): Promise<void> {
    await this.redis.set(
      this.fileKey(scope, path),
      encodeStagedFileContent(content),
      { ex: this.ttlSeconds }
    );
  }

  async deleteFile(
    scope: UncommittedChangesScope,
    path: string
  ): Promise<void> {
    await this.redis.del(this.fileKey(scope, path));
  }

  async deleteFiles(
    scope: UncommittedChangesScope,
    paths: string[]
  ): Promise<void> {
    if (paths.length === 0) return;
    await this.redis.del(...paths.map((path) => this.fileKey(scope, path)));
  }

  private sessionKey(namespace: string): string {
    return `${this.keyPrefix}${namespace}/session`;
  }

  private fileKey(scope: UncommittedChangesScope, path: string): string {
    return `${this.keyPrefix}${scope.namespace}/${scope.sessionId}/${path}`;
  }
}

function createRedisClient(
  options: UpstashUncommittedChangesStoreOptions
): RedisLikeClient {
  const url =
    options.url ??
    process.env.UPSTASH_REDIS_REST_URL ??
    process.env.KV_REST_API_URL;
  const token =
    options.token ??
    process.env.UPSTASH_REDIS_REST_TOKEN ??
    process.env.KV_REST_API_TOKEN;

  if (!url || !token) {
    throw new Error(
      "UpstashUncommittedChangesStore needs Upstash credentials. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, pass { url, token }, or pass an existing client with { redis }."
    );
  }

  let RedisConstructor: new (config: { url: string; token: string }) => RedisLikeClient;
  try {
    RedisConstructor = require("@upstash/redis").Redis;
  } catch (error) {
    throw new Error(
      "UpstashUncommittedChangesStore requires the optional peer dependency @upstash/redis. Run `npm install @upstash/redis`, or pass your own client with { redis }."
    );
  }

  return new RedisConstructor({ url, token });
}
