/**
 * LokiCMS SQL Plugin
 *
 * Universal SQL adapter with multi-database support, data federation,
 * split storage, and vector capabilities across all providers.
 *
 * @example
 * ```typescript
 * import sqlPlugin from 'lokicms-plugin-sql';
 *
 * const cms = createLokiCMS({
 *   plugins: [sqlPlugin],
 *   sql: {
 *     primary: {
 *       provider: 'postgresql',
 *       mode: 'readwrite',
 *       connection: {
 *         connectionString: process.env.DATABASE_URL,
 *       },
 *     },
 *     sources: [
 *       {
 *         name: 'legacy',
 *         provider: 'mysql',
 *         mode: 'readonly',
 *         connection: {
 *           host: 'legacy-db.example.com',
 *           database: 'legacy_data',
 *           user: 'readonly',
 *           password: process.env.LEGACY_DB_PASSWORD,
 *         },
 *         tables: {
 *           users: { collection: 'legacyUsers', syncInterval: 60 },
 *           products: { collection: 'legacyProducts', syncInterval: 30 },
 *         },
 *         autoSync: true,
 *       },
 *     ],
 *     vectors: {
 *       provider: 'postgresql',
 *       dimensions: 384,
 *       enableIndex: true,
 *     },
 *     cache: {
 *       enabled: true,
 *       ttlMinutes: 60,
 *     },
 *   },
 * });
 * ```
 */

// Default plugin export
export { default } from './plugin.js';

// Plugin access
export { getSourceManager, getSyncEngine, getVectorAdapter } from './plugin.js';

// Providers
export { createProvider, getSupportedProviders, isProviderSupported } from './providers/index.js';
export type { SQLProvider, BaseProviderOptions } from './providers/index.js';
export { BaseProvider } from './providers/index.js';
export { PostgreSQLProvider } from './providers/postgresql.js';
export { MySQLProvider } from './providers/mysql.js';
export { MariaDBProvider } from './providers/mariadb.js';
export { SQLiteProvider } from './providers/sqlite.js';

// Federation
export { createSourceManager } from './federation/source-manager.js';
export type { SourceManager, ManagedSource } from './federation/source-manager.js';
export { createSyncEngine } from './federation/sync-engine.js';
export type { SyncEngine } from './federation/sync-engine.js';
export { createCacheLayer } from './federation/cache-layer.js';
export type { CacheLayer } from './federation/cache-layer.js';

// Vectors
export { createVectorAdapter, createLokiVectorAdapter, getVectorProviderInfo } from './vectors/index.js';
export type { VectorAdapter, VectorAdapterOptions } from './vectors/index.js';
export { PgVectorAdapter } from './vectors/pgvector.js';
export { MySQLVectorAdapter } from './vectors/mysql-vector.js';
export { MariaDBVectorAdapter } from './vectors/mariadb-vector.js';
export { SQLiteVecAdapter } from './vectors/sqlite-vec.js';
export { LokiVectorAdapter } from './vectors/lokijs-vector.js';

// Query
export { createQueryBuilder } from './query/builder.js';
export type { QueryBuilder, LokiQuery, QueryOptions, BuiltQuery } from './query/builder.js';
export { createRowTransformer, createAutoMapping, createEntryTransformer } from './query/transformer.js';
export type { RowTransformer, SchemaMapping, FieldMapping } from './query/transformer.js';

// Types
export type {
  // Provider types
  SQLProviderType,
  VectorProviderType,
  ConnectionMode,

  // Connection configs
  PostgreSQLConnectionConfig,
  MySQLConnectionConfig,
  SQLiteConnectionConfig,
  ConnectionConfig,

  // Plugin config
  SQLPluginConfig,
  SourceConfig,
  VectorConfig,
  CacheConfig,
  TableMapping,

  // Provider types
  ProviderCapabilities,
  ProviderStatus,
  QueryResult,

  // Vector types
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,

  // Sync types
  SyncResult,
  ImportOptions,

  // Cache types
  CacheEntry,
  CacheStats,

  // Schema types
  DatabaseSchema,
  TableInfo,
  ColumnInfo,

  // Plugin API
  PluginDefinition,
  PluginAPI,
  PluginLogger,
  PluginHooks,
  McpTools,
  McpToolDefinition,

  // Error types
  SQLErrorCode,
} from './types.js';

// Constants
export {
  SQL_PROVIDERS,
  VECTOR_PROVIDERS,
  DEFAULT_TABLE_PREFIX,
  DEFAULT_VECTOR_DIMENSIONS,
  DEFAULT_CACHE_TTL,
  SQLError,
} from './types.js';
