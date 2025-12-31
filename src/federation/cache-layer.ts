/**
 * Cache Layer
 *
 * LokiJS cache layer for SQL queries with TTL support.
 */

import type {
  CacheConfig,
  CacheEntry,
  CacheStats,
  PluginLogger,
} from '../types.js';
import { DEFAULT_CACHE_TTL } from '../types.js';

/**
 * LokiJS collection interface (minimal)
 */
interface LokiCollection<T = Record<string, unknown>> {
  insert(doc: T): T;
  update(doc: T): T;
  findOne(query: object): T | null;
  find(query?: object): T[];
  remove(doc: T | T[]): void;
  clear(): void;
  count(): number;
}

/**
 * LokiJS database interface (minimal)
 */
interface LokiDatabase {
  getCollection<T>(name: string): LokiCollection<T> | null;
  addCollection<T>(name: string, options?: object): LokiCollection<T>;
}

/**
 * Cache entry document
 */
interface CacheDocument extends CacheEntry {
  $loki?: number;
}

/**
 * Cache layer interface
 */
export interface CacheLayer {
  /** Get cached value */
  get<T = unknown>(key: string): T | undefined;

  /** Set cached value */
  set<T = unknown>(key: string, value: T, ttlMinutes?: number): void;

  /** Check if key exists and is valid */
  has(key: string): boolean;

  /** Delete cached value */
  delete(key: string): boolean;

  /** Clear all cache */
  clear(): void;

  /** Clear cache for a collection */
  clearCollection(collection: string): number;

  /** Get cache stats */
  getStats(): CacheStats;

  /** Enable/disable cache */
  setEnabled(enabled: boolean): void;

  /** Check if enabled */
  isEnabled(): boolean;

  /** Cleanup expired entries */
  cleanup(): number;

  /** Generate cache key */
  generateKey(collection: string, query: object): string;
}

/**
 * Create cache layer
 */
export function createCacheLayer(
  lokiDb: LokiDatabase,
  config: CacheConfig,
  logger: PluginLogger
): CacheLayer {
  const collectionName = 'lokicms_cache';
  const ttlMinutes = config.ttlMinutes ?? DEFAULT_CACHE_TTL;
  const enabledCollections = config.collections ?? []; // Empty = all

  let enabled = config.enabled;
  let hits = 0;
  let misses = 0;

  // Get or create cache collection
  let cacheCollection = lokiDb.getCollection<CacheDocument>(collectionName);
  if (!cacheCollection) {
    cacheCollection = lokiDb.addCollection<CacheDocument>(collectionName, {
      indices: ['key'],
    });
  }

  /**
   * Check if collection is cacheable
   */
  function isCacheable(key: string): boolean {
    if (!enabled) return false;
    if (enabledCollections.length === 0) return true;

    // Extract collection from key (format: collection:hash)
    const collection = key.split(':')[0];
    return enabledCollections.includes(collection);
  }

  /**
   * Get cached value
   */
  function get<T = unknown>(key: string): T | undefined {
    if (!isCacheable(key)) {
      misses++;
      return undefined;
    }

    const entry = cacheCollection!.findOne({ key });

    if (!entry) {
      misses++;
      return undefined;
    }

    // Check expiration
    if (entry.expiresAt < Date.now()) {
      cacheCollection!.remove(entry);
      misses++;
      return undefined;
    }

    hits++;
    return entry.value as T;
  }

  /**
   * Set cached value
   */
  function set<T = unknown>(key: string, value: T, customTtl?: number): void {
    if (!isCacheable(key)) return;

    const now = Date.now();
    const ttl = customTtl ?? ttlMinutes;
    const expiresAt = now + ttl * 60 * 1000;

    const existing = cacheCollection!.findOne({ key });

    if (existing) {
      existing.value = value;
      existing.expiresAt = expiresAt;
      cacheCollection!.update(existing);
    } else {
      cacheCollection!.insert({
        key,
        value,
        expiresAt,
        createdAt: now,
      });
    }
  }

  /**
   * Check if key exists and is valid
   */
  function has(key: string): boolean {
    if (!isCacheable(key)) return false;

    const entry = cacheCollection!.findOne({ key });

    if (!entry) return false;

    if (entry.expiresAt < Date.now()) {
      cacheCollection!.remove(entry);
      return false;
    }

    return true;
  }

  /**
   * Delete cached value
   */
  function deleteKey(key: string): boolean {
    const entry = cacheCollection!.findOne({ key });

    if (entry) {
      cacheCollection!.remove(entry);
      return true;
    }

    return false;
  }

  /**
   * Clear all cache
   */
  function clearAll(): void {
    cacheCollection!.clear();
    hits = 0;
    misses = 0;
    logger.info('Cache cleared');
  }

  /**
   * Clear cache for a collection
   */
  function clearCollection(collection: string): number {
    const entries = cacheCollection!.find().filter((e) =>
      e.key.startsWith(`${collection}:`)
    );

    for (const entry of entries) {
      cacheCollection!.remove(entry);
    }

    return entries.length;
  }

  /**
   * Get cache stats
   */
  function getStats(): CacheStats {
    const entries = cacheCollection!.count();
    const allEntries = cacheCollection!.find();

    // Calculate approximate size (rough estimate)
    let size = 0;
    for (const entry of allEntries) {
      size += JSON.stringify(entry.value).length;
    }

    return {
      enabled,
      entries,
      size,
      hits,
      misses,
      ttlMinutes,
    };
  }

  /**
   * Enable/disable cache
   */
  function setEnabled(value: boolean): void {
    enabled = value;
    logger.info(`Cache ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Check if enabled
   */
  function isEnabled(): boolean {
    return enabled;
  }

  /**
   * Cleanup expired entries
   */
  function cleanup(): number {
    const now = Date.now();
    const expired = cacheCollection!.find().filter((e) => e.expiresAt < now);

    for (const entry of expired) {
      cacheCollection!.remove(entry);
    }

    if (expired.length > 0) {
      logger.debug(`Cleaned up ${expired.length} expired cache entries`);
    }

    return expired.length;
  }

  /**
   * Generate cache key from collection and query
   */
  function generateKey(collection: string, query: object): string {
    // Simple hash of query object
    const queryStr = JSON.stringify(query, Object.keys(query).sort());
    let hash = 0;

    for (let i = 0; i < queryStr.length; i++) {
      const char = queryStr.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32bit integer
    }

    return `${collection}:${Math.abs(hash).toString(36)}`;
  }

  // Start cleanup interval
  const cleanupInterval = setInterval(cleanup, 5 * 60 * 1000); // Every 5 minutes

  // Cleanup on module unload (if possible)
  if (typeof process !== 'undefined') {
    process.on('beforeExit', () => {
      clearInterval(cleanupInterval);
    });
  }

  return {
    get,
    set,
    has,
    delete: deleteKey,
    clear: clearAll,
    clearCollection,
    getStats,
    setEnabled,
    isEnabled,
    cleanup,
    generateKey,
  };
}
