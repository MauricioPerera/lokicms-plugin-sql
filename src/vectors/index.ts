/**
 * Vector Adapters Index
 *
 * Factory for creating vector adapters.
 */

import type { VectorProviderType, PluginLogger } from '../types.js';
import type { SQLProvider } from '../providers/base.js';
import type { VectorAdapter, VectorAdapterOptions } from './adapter.js';

// Adapter imports
import { PgVectorAdapter } from './pgvector.js';
import { MySQLVectorAdapter } from './mysql-vector.js';
import { MariaDBVectorAdapter } from './mariadb-vector.js';
import { SQLiteVecAdapter } from './sqlite-vec.js';
import { LokiVectorAdapter, LokiVectorAdapterOptions } from './lokijs-vector.js';

/**
 * Create vector adapter for a SQL provider
 */
export function createVectorAdapter(
  provider: SQLProvider,
  logger: PluginLogger,
  options?: {
    tableName?: string;
    dimensions?: number;
  }
): VectorAdapter {
  const adapterOptions: VectorAdapterOptions = {
    provider,
    logger,
    tableName: options?.tableName,
    dimensions: options?.dimensions,
  };

  switch (provider.type) {
    case 'postgresql':
      return new PgVectorAdapter(adapterOptions);

    case 'mysql':
      return new MySQLVectorAdapter(adapterOptions);

    case 'mariadb':
      return new MariaDBVectorAdapter(adapterOptions);

    case 'sqlite':
      return new SQLiteVecAdapter(adapterOptions);

    default:
      throw new Error(`Unknown provider type: ${provider.type}`);
  }
}

/**
 * Create LokiJS vector adapter
 */
export function createLokiVectorAdapter(options: LokiVectorAdapterOptions): LokiVectorAdapter {
  return new LokiVectorAdapter(options);
}

/**
 * Check if a provider type supports vectors
 */
export function supportsVectors(_type: VectorProviderType): boolean {
  // All providers support vectors (with fallbacks)
  return true;
}

/**
 * Get vector provider info
 */
export function getVectorProviderInfo(type: VectorProviderType): {
  name: string;
  nativeSupport: string;
  fallback: string;
} {
  const info: Record<VectorProviderType, { name: string; nativeSupport: string; fallback: string }> = {
    postgresql: {
      name: 'PostgreSQL',
      nativeSupport: 'pgvector extension (any version)',
      fallback: 'N/A (pgvector required)',
    },
    mysql: {
      name: 'MySQL',
      nativeSupport: 'Native VECTOR type (MySQL 9.0+)',
      fallback: 'JSON column with application-side similarity',
    },
    mariadb: {
      name: 'MariaDB',
      nativeSupport: 'Native VECTOR type with HNSW (MariaDB 11.6+)',
      fallback: 'JSON column with application-side similarity',
    },
    sqlite: {
      name: 'SQLite',
      nativeSupport: 'sqlite-vec extension',
      fallback: 'BLOB column with application-side similarity',
    },
    lokijs: {
      name: 'LokiJS',
      nativeSupport: 'In-memory with linear scan',
      fallback: 'N/A (always in-memory)',
    },
  };

  return info[type];
}

// Re-exports
export type { VectorAdapter, VectorAdapterOptions } from './adapter.js';
export { BaseVectorAdapter } from './adapter.js';
export { PgVectorAdapter } from './pgvector.js';
export { MySQLVectorAdapter } from './mysql-vector.js';
export { MariaDBVectorAdapter } from './mariadb-vector.js';
export { SQLiteVecAdapter } from './sqlite-vec.js';
export { LokiVectorAdapter } from './lokijs-vector.js';
export type { LokiVectorAdapterOptions } from './lokijs-vector.js';
