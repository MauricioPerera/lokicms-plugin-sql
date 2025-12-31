/**
 * SQLite Provider
 *
 * SQLite database provider with sqlite-vec support detection.
 */

import type {
  SQLiteConnectionConfig,
  ProviderCapabilities,
  QueryResult,
  DatabaseSchema,
  TableInfo,
  ColumnInfo,
} from '../types.js';
import { BaseProvider, BaseProviderOptions } from './base.js';

// Type for better-sqlite3
interface BetterSqlite3Database {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
  pragma(pragma: string, options?: { simple: boolean }): unknown;
  transaction<T>(fn: () => T): () => T;
  loadExtension(path: string): void;
}

interface Statement {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  columns(): ColumnDefinition[];
}

interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

interface ColumnDefinition {
  name: string;
  type: string | null;
}

// Dynamic import for better-sqlite3
let BetterSqlite3: ((filename: string, options?: object) => BetterSqlite3Database) | null = null;

async function getSQLite(): Promise<(filename: string, options?: object) => BetterSqlite3Database> {
  if (!BetterSqlite3) {
    try {
      const module = await import('better-sqlite3');
      BetterSqlite3 = module.default as unknown as (filename: string, options?: object) => BetterSqlite3Database;
    } catch {
      throw new Error(
        'better-sqlite3 package not installed. Install with: npm install better-sqlite3'
      );
    }
  }
  return BetterSqlite3;
}

/**
 * SQLite Provider
 */
export class SQLiteProvider extends BaseProvider {
  private db: BetterSqlite3Database | null = null;
  private capabilities: ProviderCapabilities | null = null;

  constructor(options: BaseProviderOptions) {
    super({ ...options, type: 'sqlite' });
  }

  /**
   * Connect to SQLite
   */
  async connect(): Promise<void> {
    if (this.connected) return;

    const Database = await getSQLite();
    const config = this.config as SQLiteConnectionConfig;

    this.db = Database(config.filename, {
      readonly: config.readonly ?? this.mode === 'readonly',
    });

    // Enable WAL mode for better concurrency (unless readonly)
    if (this.mode === 'readwrite') {
      this.db.pragma('journal_mode = WAL');
    }

    // Enable foreign keys
    this.db.pragma('foreign_keys = ON');

    this.connected = true;
    this.logger.info(`SQLite connected: ${config.filename}`);

    // Detect capabilities
    this.capabilities = await this.detectCapabilities();
  }

  /**
   * Disconnect from SQLite
   */
  async disconnect(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }

    this.connected = false;
    this.logger.info('SQLite disconnected');
  }

  /**
   * Detect database capabilities
   */
  private async detectCapabilities(): Promise<ProviderCapabilities> {
    const caps: ProviderCapabilities = {
      json: true, // SQLite 3.38+ has JSON functions
      vectors: false,
      fullText: true,
      fullTextMethod: 'FTS5',
      transactions: true,
      maxConnections: 1, // SQLite is single-connection
    };

    // Check SQLite version
    const versionResult = await this.query<{ version: string }>(
      'SELECT sqlite_version() as version'
    );
    if (versionResult.rows.length > 0) {
      const version = versionResult.rows[0].version;

      // Check for sqlite-vec extension
      // This requires the extension to be loaded
      try {
        await this.query("SELECT vec_version()");
        caps.vectors = true;
        caps.vectorInfo = `sqlite-vec with SQLite ${version}`;
      } catch {
        // sqlite-vec not available
        caps.vectorInfo = `SQLite ${version} (sqlite-vec not loaded)`;
      }
    }

    return caps;
  }

  /**
   * Get capabilities
   */
  async getCapabilities(): Promise<ProviderCapabilities> {
    if (!this.capabilities) {
      this.capabilities = await this.detectCapabilities();
    }
    return this.capabilities;
  }

  /**
   * Execute a query
   */
  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    this.assertConnected();
    this.logQuery(sql, params);

    const stmt = this.db!.prepare(sql);
    const rows = (params ? stmt.all(...params) : stmt.all()) as T[];

    let fields: Array<{ name: string; dataType: string }> | undefined;
    try {
      const columns = stmt.columns();
      fields = columns.map((c) => ({
        name: c.name,
        dataType: c.type ?? 'unknown',
      }));
    } catch {
      // Some statements don't have columns
    }

    return {
      rows,
      rowCount: rows.length,
      fields,
    };
  }

  /**
   * Execute a non-query statement
   */
  async execute(sql: string, params?: unknown[]): Promise<number> {
    this.assertConnected();
    this.assertWritable();
    this.logQuery(sql, params);

    const stmt = this.db!.prepare(sql);
    const result = params ? stmt.run(...params) : stmt.run();
    return result.changes;
  }

  /**
   * Begin transaction
   */
  async beginTransaction(): Promise<void> {
    this.assertConnected();

    if (this.inTransaction) {
      throw new Error('Transaction already in progress');
    }

    this.db!.exec('BEGIN TRANSACTION');
    this.inTransaction = true;
  }

  /**
   * Commit transaction
   */
  async commit(): Promise<void> {
    if (!this.inTransaction) {
      throw new Error('No transaction in progress');
    }

    this.db!.exec('COMMIT');
    this.inTransaction = false;
  }

  /**
   * Rollback transaction
   */
  async rollback(): Promise<void> {
    if (!this.inTransaction) {
      throw new Error('No transaction in progress');
    }

    this.db!.exec('ROLLBACK');
    this.inTransaction = false;
  }

  /**
   * Get database schema
   */
  async getSchema(): Promise<DatabaseSchema> {
    this.assertConnected();

    // Get tables
    const tablesResult = await this.query<{ name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`
    );

    const tables: TableInfo[] = [];
    for (const row of tablesResult.rows) {
      const info = await this.getTableInfo(row.name);
      if (info) tables.push(info);
    }

    // Get views
    const viewsResult = await this.query<{ name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'view'
       ORDER BY name`
    );

    return {
      tables,
      views: viewsResult.rows.map((r) => r.name),
    };
  }

  /**
   * Get table info
   */
  async getTableInfo(tableName: string): Promise<TableInfo | null> {
    this.assertConnected();

    // Get columns using PRAGMA
    const columnsResult = await this.query<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>(`PRAGMA table_info(${this.escapeIdentifier(tableName)})`);

    if (columnsResult.rows.length === 0) {
      return null;
    }

    // Get row count
    const countResult = await this.query<{ count: number }>(
      `SELECT COUNT(*) as count FROM ${this.escapeIdentifier(tableName)}`
    );

    const columns: ColumnInfo[] = columnsResult.rows.map((row) => ({
      name: row.name,
      type: row.type,
      nullable: row.notnull === 0,
      primaryKey: row.pk > 0,
      defaultValue: row.dflt_value,
    }));

    return {
      name: tableName,
      columns,
      rowCount: countResult.rows[0]?.count ?? 0,
    };
  }

  /**
   * Escape identifier
   */
  escapeIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  /**
   * Get parameter placeholder
   */
  getPlaceholder(_index: number): string {
    return '?';
  }

  /**
   * Map column type
   */
  protected override mapColumnType(type: string): string {
    const typeMap: Record<string, string> = {
      string: 'TEXT',
      text: 'TEXT',
      integer: 'INTEGER',
      bigint: 'INTEGER',
      float: 'REAL',
      double: 'REAL',
      boolean: 'INTEGER',
      date: 'TEXT',
      datetime: 'TEXT',
      json: 'TEXT',
      blob: 'BLOB',
      // sqlite-vec uses FLOAT32 arrays stored as BLOB
      vector: 'BLOB',
    };

    return typeMap[type.toLowerCase()] ?? type;
  }

  /**
   * Load sqlite-vec extension
   */
  async loadVecExtension(path: string): Promise<boolean> {
    this.assertConnected();

    try {
      this.db!.loadExtension(path);
      this.capabilities = await this.detectCapabilities();
      return this.capabilities.vectors;
    } catch (error) {
      this.logger.error(`Failed to load sqlite-vec: ${error}`);
      return false;
    }
  }

  /**
   * Create FTS5 virtual table
   */
  async createFTS5Table(
    tableName: string,
    columns: string[],
    contentTable?: string
  ): Promise<void> {
    this.assertConnected();
    this.assertWritable();

    const ftsTableName = `${tableName}_fts`;
    const columnList = columns.join(', ');

    let sql = `CREATE VIRTUAL TABLE IF NOT EXISTS ${this.escapeIdentifier(ftsTableName)} USING fts5(${columnList}`;

    if (contentTable) {
      sql += `, content=${this.escapeIdentifier(contentTable)}`;
    }

    sql += ')';

    await this.execute(sql);
    this.logger.debug(`Created FTS5 table: ${ftsTableName}`);
  }
}
