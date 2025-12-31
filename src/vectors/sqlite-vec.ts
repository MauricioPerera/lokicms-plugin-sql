/**
 * SQLite-vec Adapter
 *
 * SQLite vector adapter using sqlite-vec extension.
 */

import type {
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
} from '../types.js';
import { BaseVectorAdapter, VectorAdapterOptions } from './adapter.js';

/**
 * SQLite-vec adapter
 */
export class SQLiteVecAdapter extends BaseVectorAdapter {
  readonly type = 'sqlite' as const;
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

    // Check for sqlite-vec extension
    try {
      await this.provider.query('SELECT vec_version()');
      this.hasVectorSupport = true;
    } catch {
      this.hasVectorSupport = false;
      this.logger.warn(
        'sqlite-vec extension not loaded. Using BLOB fallback for vector storage.'
      );
    }

    // Create metadata table (for non-vector data)
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);

    await this.provider.execute(`
      CREATE TABLE IF NOT EXISTS ${metaTableName} (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL,
        collection TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    await this.provider.execute(`
      CREATE INDEX IF NOT EXISTS idx_${this.tableName}_meta_entry_id
      ON ${metaTableName} (entry_id)
    `);

    await this.provider.execute(`
      CREATE INDEX IF NOT EXISTS idx_${this.tableName}_meta_collection
      ON ${metaTableName} (collection)
    `);

    if (this.hasVectorSupport) {
      // Create virtual table for vector search using sqlite-vec
      const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

      await this.provider.execute(`
        CREATE VIRTUAL TABLE IF NOT EXISTS ${vecTableName} USING vec0(
          id TEXT PRIMARY KEY,
          vector FLOAT[${dimensions}]
        )
      `);
    } else {
      // Fallback: store vectors as BLOB
      const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

      await this.provider.execute(`
        CREATE TABLE IF NOT EXISTS ${vecTableName} (
          id TEXT PRIMARY KEY,
          vector BLOB NOT NULL
        )
      `);
    }

    this.initialized = true;
    this.logger.info(
      `SQLite vector adapter initialized with ${dimensions} dimensions ` +
      `(${this.hasVectorSupport ? 'sqlite-vec' : 'BLOB fallback'})`
    );
  }

  /**
   * Store a vector
   */
  async store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void> {
    const now = Date.now();
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);
    const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

    // Start transaction for consistency
    await this.provider.beginTransaction();

    try {
      // Insert/update metadata
      await this.provider.execute(
        `INSERT INTO ${metaTableName} (id, entry_id, collection, text_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           text_hash = excluded.text_hash,
           updated_at = excluded.updated_at`,
        [entry.id, entry.entryId, entry.collection, entry.textHash, now, now]
      );

      // Insert/update vector
      if (this.hasVectorSupport) {
        // sqlite-vec format
        const vectorJson = JSON.stringify(entry.vector);
        await this.provider.execute(
          `INSERT INTO ${vecTableName} (id, vector)
           VALUES (?, vec_f32(?))
           ON CONFLICT(id) DO UPDATE SET vector = vec_f32(excluded.vector)`,
          [entry.id, vectorJson]
        );
      } else {
        // BLOB fallback
        const vectorBlob = this.vectorToBlob(entry.vector);
        await this.provider.execute(
          `INSERT INTO ${vecTableName} (id, vector)
           VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET vector = excluded.vector`,
          [entry.id, vectorBlob]
        );
      }

      await this.provider.commit();
    } catch (error) {
      await this.provider.rollback();
      throw error;
    }
  }

  /**
   * Delete by ID
   */
  async delete(id: string): Promise<boolean> {
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);
    const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

    await this.provider.beginTransaction();

    try {
      await this.provider.execute(`DELETE FROM ${metaTableName} WHERE id = ?`, [id]);
      await this.provider.execute(`DELETE FROM ${vecTableName} WHERE id = ?`, [id]);
      await this.provider.commit();
      return true;
    } catch {
      await this.provider.rollback();
      return false;
    }
  }

  /**
   * Delete by entry ID
   */
  async deleteByEntryId(entryId: string): Promise<number> {
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);
    const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

    // Get IDs to delete
    const result = await this.provider.query<{ id: string }>(
      `SELECT id FROM ${metaTableName} WHERE entry_id = ?`,
      [entryId]
    );

    if (result.rows.length === 0) return 0;

    await this.provider.beginTransaction();

    try {
      for (const row of result.rows) {
        await this.provider.execute(`DELETE FROM ${vecTableName} WHERE id = ?`, [row.id]);
      }
      const count = await this.provider.execute(
        `DELETE FROM ${metaTableName} WHERE entry_id = ?`,
        [entryId]
      );
      await this.provider.commit();
      return count;
    } catch {
      await this.provider.rollback();
      return 0;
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
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);
    const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

    if (this.hasVectorSupport) {
      // Use sqlite-vec for KNN search
      const vectorJson = JSON.stringify(vector);

      let sql = `
        SELECT m.id, m.entry_id, m.collection,
               1 / (1 + v.distance) as similarity
        FROM ${vecTableName} v
        JOIN ${metaTableName} m ON v.id = m.id
        WHERE v.vector MATCH vec_f32(?)
        AND k = ?
      `;

      const params: unknown[] = [vectorJson, limit * 2]; // Get more for filtering

      if (collection) {
        sql = `
          SELECT m.id, m.entry_id, m.collection,
                 1 / (1 + v.distance) as similarity
          FROM ${vecTableName} v
          JOIN ${metaTableName} m ON v.id = m.id
          WHERE v.vector MATCH vec_f32(?)
          AND m.collection = ?
          ORDER BY v.distance
          LIMIT ?
        `;
        params.length = 0;
        params.push(vectorJson, collection, limit);
      }

      const result = await this.provider.query<{
        id: string;
        entry_id: string;
        collection: string;
        similarity: number;
      }>(sql, params);

      return result.rows
        .filter((r) => r.similarity >= minSimilarity)
        .slice(0, limit)
        .map((row) => ({
          id: row.id,
          entryId: row.entry_id,
          collection: row.collection,
          similarity: row.similarity,
        }));
    } else {
      // BLOB fallback - compute in application
      let sql = `
        SELECT m.id, m.entry_id, m.collection, v.vector
        FROM ${metaTableName} m
        JOIN ${vecTableName} v ON m.id = v.id
      `;
      const params: unknown[] = [];

      if (collection) {
        sql += ` WHERE m.collection = ?`;
        params.push(collection);
      }

      const result = await this.provider.query<{
        id: string;
        entry_id: string;
        collection: string;
        vector: Buffer;
      }>(sql, params);

      // Calculate cosine similarity for each row
      const results = result.rows
        .map((row) => {
          const storedVector = this.blobToVector(row.vector);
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
   * Get vector by ID
   */
  async get(id: string): Promise<VectorEntry | null> {
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);
    const vecTableName = this.provider.escapeIdentifier(`${this.tableName}_vec`);

    const result = await this.provider.queryOne<Record<string, unknown>>(`
      SELECT m.id, m.entry_id, m.collection, m.text_hash, m.created_at, m.updated_at, v.vector
      FROM ${metaTableName} m
      JOIN ${vecTableName} v ON m.id = v.id
      WHERE m.id = ?
    `, [id]);

    return result ? this.rowToEntry(result) : null;
  }

  /**
   * Create index (sqlite-vec handles this automatically)
   */
  async createIndex(_indexType?: string): Promise<boolean> {
    if (!this.hasVectorSupport) {
      this.logger.warn('Vector indexing not available without sqlite-vec');
      return false;
    }

    // sqlite-vec uses internal indexing
    this.logger.info('sqlite-vec uses automatic indexing');
    return true;
  }

  /**
   * Check if index exists
   */
  async hasIndex(): Promise<boolean> {
    // sqlite-vec has built-in indexing
    return this.hasVectorSupport;
  }

  /**
   * Count vectors
   */
  async count(collection?: string): Promise<number> {
    const metaTableName = this.provider.escapeIdentifier(`${this.tableName}_meta`);

    let sql = `SELECT COUNT(*) as count FROM ${metaTableName}`;
    const params: unknown[] = [];

    if (collection) {
      sql += ` WHERE collection = ?`;
      params.push(collection);
    }

    const result = await this.provider.queryOne<{ count: number }>(sql, params);
    return result?.count ?? 0;
  }

  /**
   * Convert row to VectorEntry
   */
  protected rowToEntry(row: Record<string, unknown>): VectorEntry {
    let vector: number[];

    if (this.hasVectorSupport) {
      vector = this.storageToVector(row.vector);
    } else {
      vector = this.blobToVector(row.vector as Buffer);
    }

    return {
      id: row.id as string,
      entryId: row.entry_id as string,
      collection: row.collection as string,
      vector,
      textHash: row.text_hash as string,
      createdAt: row.created_at as number,
      updatedAt: row.updated_at as number,
    };
  }

  /**
   * Convert vector to storage format
   */
  protected vectorToStorage(vector: number[]): string {
    return JSON.stringify(vector);
  }

  /**
   * Convert storage format to vector
   */
  protected storageToVector(value: unknown): number[] {
    if (typeof value === 'string') {
      return JSON.parse(value);
    }
    if (Array.isArray(value)) {
      return value.map((n) => Number(n));
    }
    if (Buffer.isBuffer(value)) {
      return this.blobToVector(value);
    }
    return [];
  }

  /**
   * Convert vector to BLOB (float32 array)
   */
  private vectorToBlob(vector: number[]): Buffer {
    const buffer = Buffer.alloc(vector.length * 4);
    for (let i = 0; i < vector.length; i++) {
      buffer.writeFloatLE(vector[i], i * 4);
    }
    return buffer;
  }

  /**
   * Convert BLOB to vector
   */
  private blobToVector(blob: Buffer): number[] {
    const floats: number[] = [];
    for (let i = 0; i < blob.length; i += 4) {
      floats.push(blob.readFloatLE(i));
    }
    return floats;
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
