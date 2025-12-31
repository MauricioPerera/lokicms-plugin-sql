/**
 * Vector Adapter Interface
 *
 * Unified interface for vector operations across all providers.
 */

import type {
  VectorProviderType,
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
  PluginLogger,
} from '../types.js';
import type { SQLProvider } from '../providers/base.js';

/**
 * Vector adapter interface
 */
export interface VectorAdapter {
  /** Provider type */
  readonly type: VectorProviderType;

  /** Check if vectors are supported */
  isSupported(): boolean;

  /** Initialize vector storage (create tables/indexes) */
  initialize(dimensions: number): Promise<void>;

  /** Store a vector */
  store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void>;

  /** Delete a vector */
  delete(id: string): Promise<boolean>;

  /** Delete vectors by entry ID */
  deleteByEntryId(entryId: string): Promise<number>;

  /** Delete vectors by collection */
  deleteByCollection(collection: string): Promise<number>;

  /** Search for similar vectors */
  search(
    vector: number[],
    options?: VectorSearchOptions
  ): Promise<VectorSearchResult[]>;

  /** Get vector by ID */
  get(id: string): Promise<VectorEntry | null>;

  /** Get vectors by entry ID */
  getByEntryId(entryId: string): Promise<VectorEntry[]>;

  /** Count vectors */
  count(collection?: string): Promise<number>;

  /** Create vector index */
  createIndex(indexType?: string): Promise<boolean>;

  /** Check if index exists */
  hasIndex(): Promise<boolean>;
}

/**
 * Base vector adapter options
 */
export interface VectorAdapterOptions {
  provider: SQLProvider;
  logger: PluginLogger;
  tableName?: string;
  dimensions?: number;
}

/**
 * Abstract base vector adapter
 */
export abstract class BaseVectorAdapter implements VectorAdapter {
  abstract readonly type: VectorProviderType;

  protected readonly provider: SQLProvider;
  protected readonly logger: PluginLogger;
  protected readonly tableName: string;
  protected dimensions: number;
  protected initialized: boolean = false;

  constructor(options: VectorAdapterOptions) {
    this.provider = options.provider;
    this.logger = options.logger;
    this.tableName = options.tableName ?? 'lokicms_vectors';
    this.dimensions = options.dimensions ?? 384;
  }

  /**
   * Check if vectors are supported
   */
  abstract isSupported(): boolean;

  /**
   * Initialize storage
   */
  abstract initialize(dimensions: number): Promise<void>;

  /**
   * Store vector
   */
  abstract store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void>;

  /**
   * Search vectors
   */
  abstract search(
    vector: number[],
    options?: VectorSearchOptions
  ): Promise<VectorSearchResult[]>;

  /**
   * Create index
   */
  abstract createIndex(indexType?: string): Promise<boolean>;

  /**
   * Check for index
   */
  abstract hasIndex(): Promise<boolean>;

  /**
   * Delete vector by ID
   */
  async delete(id: string): Promise<boolean> {
    const sql = `DELETE FROM ${this.provider.escapeIdentifier(this.tableName)} WHERE id = ${this.provider.getPlaceholder(0)}`;
    const count = await this.provider.execute(sql, [id]);
    return count > 0;
  }

  /**
   * Delete by entry ID
   */
  async deleteByEntryId(entryId: string): Promise<number> {
    const sql = `DELETE FROM ${this.provider.escapeIdentifier(this.tableName)} WHERE entry_id = ${this.provider.getPlaceholder(0)}`;
    return await this.provider.execute(sql, [entryId]);
  }

  /**
   * Delete by collection
   */
  async deleteByCollection(collection: string): Promise<number> {
    const sql = `DELETE FROM ${this.provider.escapeIdentifier(this.tableName)} WHERE collection = ${this.provider.getPlaceholder(0)}`;
    return await this.provider.execute(sql, [collection]);
  }

  /**
   * Get vector by ID
   */
  async get(id: string): Promise<VectorEntry | null> {
    const sql = `SELECT * FROM ${this.provider.escapeIdentifier(this.tableName)} WHERE id = ${this.provider.getPlaceholder(0)}`;
    const result = await this.provider.queryOne<Record<string, unknown>>(sql, [id]);
    return result ? this.rowToEntry(result) : null;
  }

  /**
   * Get vectors by entry ID
   */
  async getByEntryId(entryId: string): Promise<VectorEntry[]> {
    const sql = `SELECT * FROM ${this.provider.escapeIdentifier(this.tableName)} WHERE entry_id = ${this.provider.getPlaceholder(0)}`;
    const result = await this.provider.query<Record<string, unknown>>(sql, [entryId]);
    return result.rows.map((row) => this.rowToEntry(row));
  }

  /**
   * Count vectors
   */
  async count(collection?: string): Promise<number> {
    let sql = `SELECT COUNT(*) as count FROM ${this.provider.escapeIdentifier(this.tableName)}`;
    const params: unknown[] = [];

    if (collection) {
      sql += ` WHERE collection = ${this.provider.getPlaceholder(0)}`;
      params.push(collection);
    }

    const result = await this.provider.queryOne<{ count: number }>(sql, params);
    return result?.count ?? 0;
  }

  /**
   * Convert database row to VectorEntry
   */
  protected abstract rowToEntry(row: Record<string, unknown>): VectorEntry;

  /**
   * Convert vector to storage format
   */
  protected abstract vectorToStorage(vector: number[]): unknown;

  /**
   * Convert storage format to vector
   */
  protected abstract storageToVector(value: unknown): number[];

  /**
   * Generate unique ID
   */
  protected generateId(): string {
    return `v_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
  }
}

/**
 * Factory function type for vector adapters
 */
export type VectorAdapterFactory = (options: VectorAdapterOptions) => VectorAdapter;
