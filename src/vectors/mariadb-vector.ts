/**
 * MariaDB Vector Adapter
 *
 * MariaDB 11.6+ native VECTOR type adapter with HNSW indexing.
 */

import type {
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
} from '../types.js';
import { BaseVectorAdapter, VectorAdapterOptions } from './adapter.js';

/**
 * MariaDB vector adapter (MariaDB 11.6+)
 */
export class MariaDBVectorAdapter extends BaseVectorAdapter {
  readonly type = 'mariadb' as const;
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

    // Check MariaDB version for VECTOR support (11.6+)
    const versionResult = await this.provider.query<{ version: string }>(
      'SELECT VERSION() as version'
    );

    if (versionResult.rows.length > 0) {
      const version = versionResult.rows[0].version;
      const versionMatch = version.match(/^(\d+)\.(\d+)/);

      if (versionMatch) {
        const major = parseInt(versionMatch[1], 10);
        const minor = parseInt(versionMatch[2], 10);
        this.hasVectorSupport = major > 11 || (major === 11 && minor >= 6);
      }
    }

    if (!this.hasVectorSupport) {
      this.logger.warn(
        'MariaDB 11.6+ required for VECTOR type. Using JSON fallback for vector storage.'
      );
    }

    // Create vectors table
    const tableName = this.provider.escapeIdentifier(this.tableName);

    if (this.hasVectorSupport) {
      await this.provider.execute(`
        CREATE TABLE IF NOT EXISTS ${tableName} (
          id VARCHAR(255) PRIMARY KEY,
          entry_id VARCHAR(255) NOT NULL,
          collection VARCHAR(255) NOT NULL,
          vector VECTOR(${dimensions}) NOT NULL,
          text_hash VARCHAR(64) NOT NULL,
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL,
          INDEX idx_entry_id (entry_id),
          INDEX idx_collection (collection)
        )
      `);
    } else {
      // Fallback: store vectors as JSON
      await this.provider.execute(`
        CREATE TABLE IF NOT EXISTS ${tableName} (
          id VARCHAR(255) PRIMARY KEY,
          entry_id VARCHAR(255) NOT NULL,
          collection VARCHAR(255) NOT NULL,
          vector JSON NOT NULL,
          text_hash VARCHAR(64) NOT NULL,
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL,
          INDEX idx_entry_id (entry_id),
          INDEX idx_collection (collection)
        )
      `);
    }

    this.initialized = true;
    this.logger.info(
      `MariaDB vector adapter initialized with ${dimensions} dimensions ` +
      `(${this.hasVectorSupport ? 'native VECTOR with HNSW' : 'JSON fallback'})`
    );
  }

  /**
   * Store a vector
   */
  async store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void> {
    const now = Date.now();
    const vectorValue = this.vectorToStorage(entry.vector);
    const tableName = this.provider.escapeIdentifier(this.tableName);

    if (this.hasVectorSupport) {
      // MariaDB uses VEC_FromText for vector insertion
      await this.provider.execute(
        `INSERT INTO ${tableName} (id, entry_id, collection, vector, text_hash, created_at, updated_at)
         VALUES (?, ?, ?, VEC_FromText(?), ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           vector = VEC_FromText(VALUES(vector)),
           text_hash = VALUES(text_hash),
           updated_at = VALUES(updated_at)`,
        [entry.id, entry.entryId, entry.collection, vectorValue, entry.textHash, now, now]
      );
    } else {
      await this.provider.execute(
        `INSERT INTO ${tableName} (id, entry_id, collection, vector, text_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           vector = VALUES(vector),
           text_hash = VALUES(text_hash),
           updated_at = VALUES(updated_at)`,
        [entry.id, entry.entryId, entry.collection, vectorValue, entry.textHash, now, now]
      );
    }
  }

  /**
   * Search for similar vectors
   */
  async search(
    vector: number[],
    options: VectorSearchOptions = {}
  ): Promise<VectorSearchResult[]> {
    const { limit = 10, collection, minSimilarity = 0 } = options;
    const vectorValue = this.vectorToStorage(vector);
    const tableName = this.provider.escapeIdentifier(this.tableName);

    if (this.hasVectorSupport) {
      // MariaDB 11.6+ uses VEC_DISTANCE for similarity
      let sql = `
        SELECT id, entry_id, collection,
               1 / (1 + VEC_DISTANCE(vector, VEC_FromText(?))) as similarity
        FROM ${tableName}
        WHERE 1 / (1 + VEC_DISTANCE(vector, VEC_FromText(?))) >= ?
      `;

      const params: unknown[] = [vectorValue, vectorValue, minSimilarity];

      if (collection) {
        sql += ` AND collection = ?`;
        params.push(collection);
      }

      sql += ` ORDER BY VEC_DISTANCE(vector, VEC_FromText(?)) LIMIT ?`;
      params.push(vectorValue, limit);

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
    } else {
      // JSON fallback - compute cosine similarity in application
      let sql = `SELECT id, entry_id, collection, vector FROM ${tableName}`;
      const params: unknown[] = [];

      if (collection) {
        sql += ` WHERE collection = ?`;
        params.push(collection);
      }

      const result = await this.provider.query<{
        id: string;
        entry_id: string;
        collection: string;
        vector: string;
      }>(sql, params);

      // Calculate cosine similarity for each row
      const results = result.rows
        .map((row) => {
          const storedVector = this.storageToVector(row.vector);
          const similarity = this.cosineSimilarity(vector, storedVector);
          return {
            id: row.id,
            entryId: row.entry_id,
            collection: row.collection,
            similarity,
          };
        })
        .filter((r) => r.similarity >= minSimilarity)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, limit);

      return results;
    }
  }

  /**
   * Create HNSW index (MariaDB 11.6+)
   */
  async createIndex(_indexType: string = 'hnsw'): Promise<boolean> {
    if (!this.hasVectorSupport) {
      this.logger.warn('Vector indexing not available without native VECTOR type');
      return false;
    }

    const tableName = this.provider.escapeIdentifier(this.tableName);
    const indexName = `idx_${this.tableName}_vector_hnsw`;

    try {
      // MariaDB 11.6+ supports HNSW index on VECTOR columns
      await this.provider.execute(`
        CREATE INDEX IF NOT EXISTS ${indexName}
        ON ${tableName} (vector)
        USING HNSW
      `);

      this.logger.info('Created HNSW index on vectors table');
      return true;
    } catch (error) {
      this.logger.error(`Failed to create HNSW index: ${error}`);
      return false;
    }
  }

  /**
   * Check if vector index exists
   */
  async hasIndex(): Promise<boolean> {
    const result = await this.provider.query<{ Key_name: string }>(
      `SHOW INDEX FROM ${this.provider.escapeIdentifier(this.tableName)}
       WHERE Key_name LIKE 'idx_%_vector_%'`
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
   * Convert vector to MariaDB format
   */
  protected vectorToStorage(vector: number[]): string {
    // MariaDB VEC_FromText expects: '[0.1,0.2,0.3]'
    return `[${vector.join(',')}]`;
  }

  /**
   * Convert MariaDB format to vector
   */
  protected storageToVector(value: unknown): number[] {
    if (typeof value === 'string') {
      try {
        // Try JSON parse first
        return JSON.parse(value);
      } catch {
        // MariaDB VECTOR format: [0.1,0.2,0.3]
        return value
          .slice(1, -1)
          .split(',')
          .map((n) => parseFloat(n));
      }
    }
    if (Buffer.isBuffer(value)) {
      // MariaDB may return VECTOR as binary
      // Convert float32 array from buffer
      const floats: number[] = [];
      for (let i = 0; i < value.length; i += 4) {
        floats.push(value.readFloatLE(i));
      }
      return floats;
    }
    if (Array.isArray(value)) {
      return value.map((n) => Number(n));
    }
    return [];
  }

  /**
   * Compute cosine similarity between two vectors
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
    return magnitude === 0 ? 0 : dotProduct / magnitude;
  }
}
