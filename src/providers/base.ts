/**
 * Base SQL Provider
 *
 * Abstract class defining the interface for all SQL database providers.
 */

import type {
  SQLProviderType,
  ConnectionMode,
  ConnectionConfig,
  ProviderCapabilities,
  ProviderStatus,
  QueryResult,
  DatabaseSchema,
  TableInfo,
  ColumnInfo,
  PluginLogger,
} from '../types.js';

/**
 * Base provider interface
 */
export interface SQLProvider {
  /** Provider type */
  readonly type: SQLProviderType;

  /** Connection mode */
  readonly mode: ConnectionMode;

  /** Check if connected */
  isConnected(): boolean;

  /** Connect to database */
  connect(): Promise<void>;

  /** Disconnect from database */
  disconnect(): Promise<void>;

  /** Get connection status */
  getStatus(): Promise<ProviderStatus>;

  /** Get database capabilities */
  getCapabilities(): Promise<ProviderCapabilities>;

  /** Execute a query */
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;

  /** Execute a query and return first row */
  queryOne<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T | null>;

  /** Execute a non-query statement */
  execute(sql: string, params?: unknown[]): Promise<number>;

  /** Begin a transaction */
  beginTransaction(): Promise<void>;

  /** Commit transaction */
  commit(): Promise<void>;

  /** Rollback transaction */
  rollback(): Promise<void>;

  /** Get database schema */
  getSchema(): Promise<DatabaseSchema>;

  /** Get table info */
  getTableInfo(tableName: string): Promise<TableInfo | null>;

  /** Check if table exists */
  tableExists(tableName: string): Promise<boolean>;

  /** Create table */
  createTable(
    tableName: string,
    columns: ColumnInfo[],
    ifNotExists?: boolean
  ): Promise<void>;

  /** Drop table */
  dropTable(tableName: string, ifExists?: boolean): Promise<void>;

  /** Escape identifier (table/column name) */
  escapeIdentifier(name: string): string;

  /** Get placeholder for parameterized queries */
  getPlaceholder(index: number): string;
}

/**
 * Base provider options
 */
export interface BaseProviderOptions {
  type: SQLProviderType;
  mode: ConnectionMode;
  connection: ConnectionConfig;
  logger: PluginLogger;
  tablePrefix?: string;
}

/**
 * Abstract base provider class
 */
export abstract class BaseProvider implements SQLProvider {
  readonly type: SQLProviderType;
  readonly mode: ConnectionMode;
  protected readonly config: ConnectionConfig;
  protected readonly logger: PluginLogger;
  protected readonly tablePrefix: string;
  protected connected: boolean = false;
  protected inTransaction: boolean = false;

  constructor(options: BaseProviderOptions) {
    this.type = options.type;
    this.mode = options.mode;
    this.config = options.connection;
    this.logger = options.logger;
    this.tablePrefix = options.tablePrefix ?? 'lokicms_';
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Abstract methods to be implemented by providers
   */
  abstract connect(): Promise<void>;
  abstract disconnect(): Promise<void>;
  abstract getCapabilities(): Promise<ProviderCapabilities>;
  abstract query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  abstract execute(sql: string, params?: unknown[]): Promise<number>;
  abstract beginTransaction(): Promise<void>;
  abstract commit(): Promise<void>;
  abstract rollback(): Promise<void>;
  abstract getSchema(): Promise<DatabaseSchema>;
  abstract getTableInfo(tableName: string): Promise<TableInfo | null>;
  abstract escapeIdentifier(name: string): string;
  abstract getPlaceholder(index: number): string;

  /**
   * Get connection status
   */
  async getStatus(): Promise<ProviderStatus> {
    const capabilities = this.connected
      ? await this.getCapabilities()
      : {
          json: false,
          vectors: false,
          fullText: false,
          transactions: true,
        };

    return {
      connected: this.connected,
      provider: this.type,
      mode: this.mode,
      capabilities,
    };
  }

  /**
   * Query and return first row
   */
  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T | null> {
    const result = await this.query<T>(sql, params);
    return result.rows[0] ?? null;
  }

  /**
   * Check if table exists
   */
  async tableExists(tableName: string): Promise<boolean> {
    const info = await this.getTableInfo(tableName);
    return info !== null;
  }

  /**
   * Create table (default implementation)
   */
  async createTable(
    tableName: string,
    columns: ColumnInfo[],
    ifNotExists = true
  ): Promise<void> {
    if (this.mode === 'readonly') {
      throw new Error('Cannot create table on readonly connection');
    }

    const columnDefs = columns.map((col) => {
      let def = `${this.escapeIdentifier(col.name)} ${this.mapColumnType(col.type)}`;
      if (!col.nullable) def += ' NOT NULL';
      if (col.primaryKey) def += ' PRIMARY KEY';
      if (col.defaultValue !== undefined) {
        def += ` DEFAULT ${this.formatDefault(col.defaultValue)}`;
      }
      return def;
    });

    const ifNotExistsClause = ifNotExists ? 'IF NOT EXISTS ' : '';
    const sql = `CREATE TABLE ${ifNotExistsClause}${this.escapeIdentifier(tableName)} (${columnDefs.join(', ')})`;

    await this.execute(sql);
    this.logger.debug(`Created table: ${tableName}`);
  }

  /**
   * Drop table
   */
  async dropTable(tableName: string, ifExists = true): Promise<void> {
    if (this.mode === 'readonly') {
      throw new Error('Cannot drop table on readonly connection');
    }

    const ifExistsClause = ifExists ? 'IF EXISTS ' : '';
    const sql = `DROP TABLE ${ifExistsClause}${this.escapeIdentifier(tableName)}`;

    await this.execute(sql);
    this.logger.debug(`Dropped table: ${tableName}`);
  }

  /**
   * Map generic type to provider-specific type
   */
  protected mapColumnType(type: string): string {
    // Default mapping, providers can override
    const typeMap: Record<string, string> = {
      string: 'VARCHAR(255)',
      text: 'TEXT',
      integer: 'INTEGER',
      bigint: 'BIGINT',
      float: 'REAL',
      double: 'DOUBLE PRECISION',
      boolean: 'BOOLEAN',
      date: 'DATE',
      datetime: 'TIMESTAMP',
      json: 'TEXT',
      blob: 'BLOB',
    };

    return typeMap[type.toLowerCase()] ?? type;
  }

  /**
   * Format default value for SQL
   */
  protected formatDefault(value: unknown): string {
    if (value === null) return 'NULL';
    if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'number') return String(value);
    return String(value);
  }

  /**
   * Assert connected
   */
  protected assertConnected(): void {
    if (!this.connected) {
      throw new Error(`${this.type} provider not connected`);
    }
  }

  /**
   * Assert writable
   */
  protected assertWritable(): void {
    if (this.mode === 'readonly') {
      throw new Error(`${this.type} provider is readonly`);
    }
  }

  /**
   * Get prefixed table name
   */
  protected getTableName(name: string): string {
    return `${this.tablePrefix}${name}`;
  }

  /**
   * Log query for debugging
   */
  protected logQuery(sql: string, params?: unknown[]): void {
    this.logger.debug(`[${this.type}] Query: ${sql}`, params ? { params } : {});
  }
}

/**
 * Provider factory function type
 */
export type ProviderFactory = (options: BaseProviderOptions) => SQLProvider;
