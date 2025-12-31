/**
 * LokiJS Vector Adapter
 *
 * In-memory vector storage using LokiJS for caching and local-first use.
 */

import type {
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
  PluginLogger,
} from '../types.js';
import type { VectorAdapter } from './adapter.js';

/**
 * LokiJS collection interface (minimal)
 */
interface LokiCollection<T> {
  insert(doc: T): T;
  update(doc: T): T;
  findOne(query: object): T | null;
  find(query?: object): T[];
  remove(doc: T): void;
  count(query?: object): number;
  clear(): void;
}

/**
 * LokiJS database interface (minimal)
 */
interface LokiDatabase {
  getCollection<T>(name: string): LokiCollection<T> | null;
  addCollection<T>(name: string, options?: object): LokiCollection<T>;
}

/**
 * Stored vector document
 */
interface VectorDocument extends VectorEntry {
  $loki?: number;
}

/**
 * LokiJS vector adapter options
 */
export interface LokiVectorAdapterOptions {
  db: LokiDatabase;
  logger: PluginLogger;
  collectionName?: string;
  dimensions?: number;
}

/**
 * LokiJS vector adapter (in-memory)
 */
export class LokiVectorAdapter implements VectorAdapter {
  readonly type = 'lokijs' as const;

  private readonly db: LokiDatabase;
  private readonly logger: PluginLogger;
  private readonly collectionName: string;
  private collection: LokiCollection<VectorDocument> | null = null;

  constructor(options: LokiVectorAdapterOptions) {
    this.db = options.db;
    this.logger = options.logger;
    this.collectionName = options.collectionName ?? 'lokicms_vectors';
  }

  /**
   * Always supported (in-memory)
   */
  isSupported(): boolean {
    return true;
  }

  /**
   * Initialize vector storage
   */
  async initialize(dimensions: number): Promise<void> {
    // Get or create collection
    this.collection = this.db.getCollection<VectorDocument>(this.collectionName);

    if (!this.collection) {
      this.collection = this.db.addCollection<VectorDocument>(this.collectionName, {
        indices: ['entryId', 'collection'],
      });
    }

    this.logger.info(
      `LokiJS vector adapter initialized with ${dimensions} dimensions (in-memory)`
    );
  }

  /**
   * Store a vector
   */
  async store(entry: Omit<VectorEntry, 'createdAt' | 'updatedAt'>): Promise<void> {
    if (!this.collection) {
      throw new Error('LokiJS vector adapter not initialized');
    }

    const now = Date.now();

    // Check if exists
    const existing = this.collection.findOne({ id: entry.id });

    if (existing) {
      // Update
      existing.vector = entry.vector;
      existing.textHash = entry.textHash;
      existing.updatedAt = now;
      this.collection.update(existing);
    } else {
      // Insert
      this.collection.insert({
        id: entry.id,
        entryId: entry.entryId,
        collection: entry.collection,
        vector: entry.vector,
        textHash: entry.textHash,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  /**
   * Delete vector by ID
   */
  async delete(id: string): Promise<boolean> {
    if (!this.collection) return false;

    const doc = this.collection.findOne({ id });
    if (doc) {
      this.collection.remove(doc);
      return true;
    }
    return false;
  }

  /**
   * Delete by entry ID
   */
  async deleteByEntryId(entryId: string): Promise<number> {
    if (!this.collection) return 0;

    const docs = this.collection.find({ entryId });
    for (const doc of docs) {
      this.collection.remove(doc);
    }
    return docs.length;
  }

  /**
   * Delete by collection
   */
  async deleteByCollection(collection: string): Promise<number> {
    if (!this.collection) return 0;

    const docs = this.collection.find({ collection });
    for (const doc of docs) {
      this.collection.remove(doc);
    }
    return docs.length;
  }

  /**
   * Search for similar vectors using linear scan
   */
  async search(
    vector: number[],
    options: VectorSearchOptions = {}
  ): Promise<VectorSearchResult[]> {
    if (!this.collection) return [];

    const { limit = 10, collection, minSimilarity = 0 } = options;

    // Get all documents (optionally filtered by collection)
    const docs = collection
      ? this.collection.find({ collection })
      : this.collection.find();

    // Calculate cosine similarity for each
    const results = docs
      .map((doc) => ({
        id: doc.id,
        entryId: doc.entryId,
        collection: doc.collection,
        similarity: this.cosineSimilarity(vector, doc.vector),
      }))
      .filter((r) => r.similarity >= minSimilarity)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);

    return results;
  }

  /**
   * Get vector by ID
   */
  async get(id: string): Promise<VectorEntry | null> {
    if (!this.collection) return null;

    const doc = this.collection.findOne({ id });
    return doc ? this.docToEntry(doc) : null;
  }

  /**
   * Get vectors by entry ID
   */
  async getByEntryId(entryId: string): Promise<VectorEntry[]> {
    if (!this.collection) return [];

    const docs = this.collection.find({ entryId });
    return docs.map((doc) => this.docToEntry(doc));
  }

  /**
   * Count vectors
   */
  async count(collection?: string): Promise<number> {
    if (!this.collection) return 0;

    return collection
      ? this.collection.count({ collection })
      : this.collection.count();
  }

  /**
   * Create index (no-op for LokiJS, uses built-in indices)
   */
  async createIndex(_indexType?: string): Promise<boolean> {
    this.logger.info('LokiJS uses linear scan for vector search');
    return true;
  }

  /**
   * Check if index exists (always true for LokiJS)
   */
  async hasIndex(): Promise<boolean> {
    return true;
  }

  /**
   * Clear all vectors
   */
  async clear(): Promise<void> {
    if (this.collection) {
      this.collection.clear();
    }
  }

  /**
   * Convert document to VectorEntry
   */
  private docToEntry(doc: VectorDocument): VectorEntry {
    return {
      id: doc.id,
      entryId: doc.entryId,
      collection: doc.collection,
      vector: doc.vector,
      textHash: doc.textHash,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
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

/**
 * Create LokiJS vector adapter
 */
export function createLokiVectorAdapter(options: LokiVectorAdapterOptions): LokiVectorAdapter {
  return new LokiVectorAdapter(options);
}
