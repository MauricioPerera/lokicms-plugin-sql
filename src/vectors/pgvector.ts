/**
 * pgvector Adapter
 *
 * PostgreSQL vector adapter using pgvector extension.
 */

import type {
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
} from '../types.js';
import { BaseVectorAdapter, VectorAdapterOptions } from './adapter.js';

/**
 * pgvector adapter for PostgreSQL
 */
export class PgVectorAdapter extends BaseVectorAdapter {
  readonly type = 'postgresql' as const;
  private hasVectorSupport: boolean = false;

  constructor(options: VectorAdapterOptions) {
    super(options);
  }

  /**
   * Check if vectors are supported
   */
  isSupported(): boolean {
    return this.hasVectorSupport;
  }

  /**
   * Initialize vector storage
   */
  async initialize(dimensions: number): Promise<void> {
    this.dimensions = dimensions;

    // Check for pgvector extension
    const result = await this.provider.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname = 'vector'"
    );

    this.hasVectorSupport = result.rows.length > 0;

    if (!this.hasVectorSupport) {
      this.logger.warn(
        'pgvector extension not installed. Vector operations will not be available.'
      );
      return;
    }

    // Create vectors table
    const tableName = this.provider.escapeIdentifier(this.tableName);

    await this.provider.execute(`
      CREATE TABLE IF NOT EXISTS ${tableName} (
        id VARCHAR(255) PRIMARY KEY,
        entry_id VARCHAR(255) NOT NULL,
        collection VARCHAR(255) NOT NULL,
        vector vector(${dimensions}),
        text_hash VARCHAR(64) NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )
    `);

    // Create indexes
    await this.provider.execute(`
      CREATE INDEX IF NOT EXISTS idx_${this.tableName}_entry_id
      ON ${tableName} (entry_id)
    `);

    await this.provider.execute(`
      CREATE INDEX IF NOT EXISTS idx_${this.tableName}_collection
      ON ${tableName} (collection)
    `);

    this.initialized = true;
    this.logger.info(`pgvector adapter initialized with ${dimensions} dimensions`);
  }

  /**
   * Store a vector
   */
  async store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void> {
    if (!this.hasVectorSupport) {
      throw new Error('pgvector not available');
    }

    const now = Date.now();
    const vectorStr = this.vectorToStorage(entry.vector);
    const tableName = this.provider.escapeIdentifier(this.tableName);

    await this.provider.execute(
      `INSERT INTO ${tableName} (id, entry_id, collection, vector, text_hash, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         vector = EXCLUDED.vector,
         text_hash = EXCLUDED.text_hash,
         updated_at = EXCLUDED.updated_at`,
      [entry.id, entry.entryId, entry.collection, vectorStr, entry.textHash, now, now]
    );
  }

  /**
   * Search for similar vectors using cosine similarity
   */
  async search(
    vector: number[],
    options: VectorSearchOptions = {}
  ): Promise<VectorSearchResult[]> {
    if (!this.hasVectorSupport) {
      return [];
    }

    const { limit = 10, collection, minSimilarity = 0 } = options;
    const vectorStr = this.vectorToStorage(vector);
    const tableName = this.provider.escapeIdentifier(this.tableName);

    let sql = `
      SELECT id, entry_id, collection,
             1 - (vector <=> $1::vector) as similarity
      FROM ${tableName}
      WHERE 1 - (vector <=> $1::vector) >= $2
    `;

    const params: unknown[] = [vectorStr, minSimilarity];

    if (collection) {
      sql += ` AND collection = $3`;
      params.push(collection);
    }

    sql += ` ORDER BY vector <=> $1::vector LIMIT $${params.length + 1}`;
    params.push(limit);

    const result = await this.provider.query<{
      id: string;
      entry_id: string;
      collection: string;
      similarity: number;
    }>(sql, params);

    return result.rows.map((row) => ({
      id: row.id,
      entryId: row.entry_id,
      collection: row.collection,
      similarity: row.similarity,
    }));
  }

  /**
   * Create HNSW index for faster search
   */
  async createIndex(indexType: string = 'hnsw'): Promise<boolean> {
    if (!this.hasVectorSupport) {
      return false;
    }

    const tableName = this.provider.escapeIdentifier(this.tableName);
    const indexName = `idx_${this.tableName}_vector_${indexType}`;

    try {
      if (indexType === 'hnsw') {
        // HNSW index - good for most use cases
        await this.provider.execute(`
          CREATE INDEX IF NOT EXISTS ${indexName}
          ON ${tableName} USING hnsw (vector vector_cosine_ops)
          WITH (m = 16, ef_construction = 64)
        `);
      } else if (indexType === 'ivfflat') {
        // IVFFlat index - requires training data
        await this.provider.execute(`
          CREATE INDEX IF NOT EXISTS ${indexName}
          ON ${tableName} USING ivfflat (vector vector_cosine_ops)
          WITH (lists = 100)
        `);
      } else {
        this.logger.warn(`Unknown index type: ${indexType}`);
        return false;
      }

      this.logger.info(`Created ${indexType.toUpperCase()} index on vectors table`);
      return true;
    } catch (error) {
      this.logger.error(`Failed to create index: ${error}`);
      return false;
    }
  }

  /**
   * Check if vector index exists
   */
  async hasIndex(): Promise<boolean> {
    const result = await this.provider.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE tablename = $1 AND indexname LIKE 'idx_%_vector_%'`,
      [this.tableName]
    );

    return result.rows.length > 0;
  }

  /**
   * Convert row to VectorEntry
   */
  protected rowToEntry(row: Record<string, unknown>): VectorEntry {
    return {
      id: row.id as string,
      entryId: row.entry_id as string,
      collection: row.collection as string,
      vector: this.storageToVector(row.vector),
      textHash: row.text_hash as string,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    };
  }

  /**
   * Convert vector to PostgreSQL format
   */
  protected vectorToStorage(vector: number[]): string {
    return `[${vector.join(',')}]`;
  }

  /**
   * Convert PostgreSQL format to vector
   */
  protected storageToVector(value: unknown): number[] {
    if (typeof value === 'string') {
      // Format: [0.1,0.2,0.3]
      return value
        .slice(1, -1)
        .split(',')
        .map((n) => parseFloat(n));
    }
    if (Array.isArray(value)) {
      return value.map((n) => Number(n));
    }
    return [];
  }
}
