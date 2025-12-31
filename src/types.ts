/**
 * LokiCMS SQL Plugin - Type Definitions
 */

// =============================================================================
// PROVIDER TYPES
// =============================================================================

/**
 * Supported SQL providers
 */
export type SQLProviderType = 'postgresql' | 'mysql' | 'mariadb' | 'sqlite';

/**
 * Vector storage providers (includes lokijs for in-memory)
 */
export type VectorProviderType = SQLProviderType | 'lokijs';

/**
 * Connection mode
 */
export type ConnectionMode = 'readwrite' | 'readonly';

// =============================================================================
// CONNECTION CONFIGURATION
// =============================================================================

/**
 * PostgreSQL connection config
 */
export interface PostgreSQLConnectionConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean | { rejectUnauthorized?: boolean };
}

/**
 * MySQL/MariaDB connection config
 */
export interface MySQLConnectionConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean | object;
}

/**
 * SQLite connection config
 */
export interface SQLiteConnectionConfig {
  filename: string; // Path or ':memory:'
  readonly?: boolean;
}

/**
 * Union of all connection configs
 */
export type ConnectionConfig =
  | PostgreSQLConnectionConfig
  | MySQLConnectionConfig
  | SQLiteConnectionConfig;

// =============================================================================
// TABLE MAPPING
// =============================================================================

/**
 * Table to collection mapping
 */
export interface TableMapping {
  /** Target LokiJS collection name */
  collection: string;
  /** Sync interval in minutes (for readonly sources) */
  syncInterval?: number;
  /** Primary key column (default: 'id') */
  primaryKey?: string;
  /** Transform function for rows */
  transform?: (row: Record<string, unknown>) => Record<string, unknown>;
  /** Columns to select (default: all) */
  columns?: string[];
  /** WHERE clause for filtering */
  where?: string;
}

// =============================================================================
// PLUGIN CONFIGURATION
// =============================================================================

/**
 * Source configuration (for data federation)
 */
export interface SourceConfig {
  /** Unique source name */
  name: string;
  /** Provider type */
  provider: SQLProviderType;
  /** Connection mode (sources are typically readonly) */
  mode: ConnectionMode;
  /** Connection configuration */
  connection: ConnectionConfig;
  /** Table mappings */
  tables: Record<string, TableMapping>;
  /** Auto-sync enabled */
  autoSync?: boolean;
}

/**
 * Vector storage configuration
 */
export interface VectorConfig {
  /** Provider for vector storage */
  provider: VectorProviderType;
  /** Connection (if not lokijs) */
  connection?: ConnectionConfig;
  /** Vector dimensions */
  dimensions?: number;
  /** Enable vector indexing */
  enableIndex?: boolean;
}

/**
 * Cache configuration
 */
export interface CacheConfig {
  /** Enable caching */
  enabled: boolean;
  /** TTL in minutes */
  ttlMinutes?: number;
  /** Collections to cache (empty = all) */
  collections?: string[];
}

/**
 * Main plugin configuration
 */
export interface SQLPluginConfig {
  /** Primary data source */
  primary?: {
    provider: SQLProviderType;
    mode: ConnectionMode;
    connection: ConnectionConfig;
  };

  /** Additional readonly sources */
  sources?: SourceConfig[];

  /** Vector storage configuration */
  vectors?: VectorConfig;

  /** Cache configuration */
  cache?: CacheConfig;

  /** Table prefix for LokiCMS tables */
  tablePrefix?: string;

  /** Enable debug logging */
  debug?: boolean;
}

// =============================================================================
// PROVIDER INTERFACE
// =============================================================================

/**
 * Database capabilities
 */
export interface ProviderCapabilities {
  /** Supports JSONB/JSON columns */
  json: boolean;
  /** Supports vector data type */
  vectors: boolean;
  /** Vector extension/version info */
  vectorInfo?: string;
  /** Supports full-text search */
  fullText: boolean;
  /** Full-text method (tsvector, FULLTEXT, FTS5) */
  fullTextMethod?: string;
  /** Supports transactions */
  transactions: boolean;
  /** Max connections */
  maxConnections?: number;
}

/**
 * Query result
 */
export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
  fields?: Array<{ name: string; dataType: string }>;
}

/**
 * Provider status
 */
export interface ProviderStatus {
  connected: boolean;
  provider: SQLProviderType;
  version?: string;
  database?: string;
  mode: ConnectionMode;
  capabilities: ProviderCapabilities;
  error?: string;
}

// =============================================================================
// VECTOR TYPES
// =============================================================================

/**
 * Vector entry
 */
export interface VectorEntry {
  id: string;
  entryId: string;
  collection: string;
  vector: number[];
  textHash: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Vector search options
 */
export interface VectorSearchOptions {
  limit?: number;
  collection?: string;
  minSimilarity?: number;
}

/**
 * Vector search result
 */
export interface VectorSearchResult {
  id: string;
  entryId: string;
  collection: string;
  similarity: number;
}

// =============================================================================
// SYNC TYPES
// =============================================================================

/**
 * Sync result
 */
export interface SyncResult {
  success: boolean;
  source: string;
  table: string;
  collection: string;
  inserted: number;
  updated: number;
  deleted: number;
  errors: string[];
  duration: number;
}

/**
 * Import options
 */
export interface ImportOptions {
  /** Source name */
  source: string;
  /** Table to import */
  table?: string;
  /** Full refresh (delete existing) */
  fullRefresh?: boolean;
  /** Batch size */
  batchSize?: number;
}

// =============================================================================
// CACHE TYPES
// =============================================================================

/**
 * Cache entry
 */
export interface CacheEntry {
  key: string;
  value: unknown;
  expiresAt: number;
  createdAt: number;
}

/**
 * Cache stats
 */
export interface CacheStats {
  enabled: boolean;
  entries: number;
  size: number;
  hits: number;
  misses: number;
  ttlMinutes: number;
}

// =============================================================================
// SCHEMA TYPES
// =============================================================================

/**
 * Column info
 */
export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: unknown;
}

/**
 * Table info
 */
export interface TableInfo {
  name: string;
  schema?: string;
  columns: ColumnInfo[];
  rowCount?: number;
}

/**
 * Database schema
 */
export interface DatabaseSchema {
  tables: TableInfo[];
  views?: string[];
}

// =============================================================================
// PLUGIN API TYPES
// =============================================================================

/**
 * Logger interface
 */
export interface PluginLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
}

/**
 * MCP Tool definition
 */
export interface McpToolDefinition {
  description: string;
  inputSchema: unknown;
  handler(input: unknown): Promise<unknown>;
}

/**
 * MCP Tools registry
 */
export interface McpTools {
  registerTool(name: string, tool: McpToolDefinition): void;
}

/**
 * Plugin hooks
 */
export interface PluginHooks {
  on(event: string, callback: (...args: unknown[]) => void): void;
  emit(event: string, ...args: unknown[]): void;
}

/**
 * Plugin API
 */
export interface PluginAPI {
  config: Record<string, unknown>;
  logger: PluginLogger;
  hooks: PluginHooks;
  mcp: McpTools;
  services: {
    entries: unknown;
    contentTypes: unknown;
    [key: string]: unknown;
  };
}

/**
 * Plugin definition
 */
export interface PluginDefinition {
  name: string;
  version: string;
  description: string;
  register(api: PluginAPI): Promise<void>;
}

// =============================================================================
// CONSTANTS
// =============================================================================

/** Supported providers */
export const SQL_PROVIDERS: readonly SQLProviderType[] = [
  'postgresql',
  'mysql',
  'mariadb',
  'sqlite',
] as const;

/** Vector providers */
export const VECTOR_PROVIDERS: readonly VectorProviderType[] = [
  ...SQL_PROVIDERS,
  'lokijs',
] as const;

/** Default table prefix */
export const DEFAULT_TABLE_PREFIX = 'lokicms_';

/** Default vector dimensions */
export const DEFAULT_VECTOR_DIMENSIONS = 384;

/** Default cache TTL */
export const DEFAULT_CACHE_TTL = 60;

// =============================================================================
// ERROR TYPES
// =============================================================================

/**
 * SQL error codes
 */
export type SQLErrorCode =
  | 'NOT_CONFIGURED'
  | 'CONNECTION_FAILED'
  | 'QUERY_FAILED'
  | 'PROVIDER_NOT_FOUND'
  | 'SOURCE_NOT_FOUND'
  | 'SYNC_FAILED'
  | 'VECTOR_NOT_SUPPORTED'
  | 'READONLY_SOURCE'
  | 'INVALID_CONFIG';

/**
 * SQL error
 */
export class SQLError extends Error {
  constructor(
    message: string,
    public code: SQLErrorCode,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SQLError';
  }
}
