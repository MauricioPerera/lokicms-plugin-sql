/**
 * MariaDB Provider
 *
 * MariaDB database provider with vector support detection (MariaDB 11.6+).
 * Uses mysql2 driver for compatibility.
 */

import type {
  MySQLConnectionConfig,
  ProviderCapabilities,
  QueryResult,
  DatabaseSchema,
  TableInfo,
  ColumnInfo,
} from '../types.js';
import { BaseProvider, BaseProviderOptions } from './base.js';

// Dynamic import for mysql2 (compatible with MariaDB)
let mysql2: typeof import('mysql2/promise') | null = null;

async function getMySQL(): Promise<typeof import('mysql2/promise')> {
  if (!mysql2) {
    try {
      mysql2 = await import('mysql2/promise');
    } catch {
      throw new Error(
        'mysql2 package not installed. Install with: npm install mysql2'
      );
    }
  }
  return mysql2;
}

/**
 * MariaDB Provider
 */
export class MariaDBProvider extends BaseProvider {
  private pool: import('mysql2/promise').Pool | null = null;
  private connection: import('mysql2/promise').PoolConnection | null = null;
  private capabilities: ProviderCapabilities | null = null;
  private version: string = '';

  constructor(options: BaseProviderOptions) {
    super({ ...options, type: 'mariadb' });
  }

  /**
   * Connect to MariaDB
   */
  async connect(): Promise<void> {
    if (this.connected) return;

    const mysql = await getMySQL();
    const config = this.config as MySQLConnectionConfig;

    this.pool = mysql.createPool({
      host: config.host,
      port: config.port ?? 3306,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl as import('mysql2/promise').SslOptions | undefined,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      enableKeepAlive: true,
    });

    // Test connection
    const testConn = await this.pool.getConnection();
    testConn.release();

    this.connected = true;
    this.logger.info('MariaDB connected');

    // Detect capabilities
    this.capabilities = await this.detectCapabilities();
  }

  /**
   * Disconnect from MariaDB
   */
  async disconnect(): Promise<void> {
    if (this.connection) {
      this.connection.release();
      this.connection = null;
    }

    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }

    this.connected = false;
    this.logger.info('MariaDB disconnected');
  }

  /**
   * Detect database capabilities
   */
  private async detectCapabilities(): Promise<ProviderCapabilities> {
    const caps: ProviderCapabilities = {
      json: true, // MariaDB 10.2+ has JSON
      vectors: false,
      fullText: true,
      fullTextMethod: 'FULLTEXT',
      transactions: true,
    };

    // Get version
    try {
      const result = await this.query<{ version: string }>(
        'SELECT VERSION() as version'
      );
      if (result.rows.length > 0) {
        this.version = result.rows[0].version;

        // MariaDB 11.6+ supports VECTOR type with HNSW indexing
        // Version format: 11.6.0-MariaDB
        const versionMatch = this.version.match(/^(\d+)\.(\d+)/);
        if (versionMatch) {
          const major = parseInt(versionMatch[1], 10);
          const minor = parseInt(versionMatch[2], 10);
          if (major > 11 || (major === 11 && minor >= 6)) {
            caps.vectors = true;
            caps.vectorInfo = `MariaDB ${this.version} native VECTOR with HNSW`;
          }
        }
      }
    } catch {
      // Ignore
    }

    // Get max connections
    try {
      const result = await this.query<{ Value: string }>(
        "SHOW VARIABLES LIKE 'max_connections'"
      );
      if (result.rows.length > 0) {
        caps.maxConnections = parseInt(result.rows[0].Value, 10);
      }
    } catch {
      // Ignore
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

    const conn = this.connection ?? this.pool!;
    const [rows, fields] = await conn.query(sql, params);

    const resultRows = Array.isArray(rows) ? rows : [];

    return {
      rows: resultRows as T[],
      rowCount: resultRows.length,
      fields: fields?.map((f) => ({
        name: f.name,
        dataType: String(f.type ?? 0),
      })),
    };
  }

  /**
   * Execute a non-query statement
   */
  async execute(sql: string, params?: unknown[]): Promise<number> {
    this.assertConnected();
    this.assertWritable();
    this.logQuery(sql, params);

    const conn = this.connection ?? this.pool!;
    const [result] = await conn.execute(sql, params);

    return (result as import('mysql2/promise').ResultSetHeader).affectedRows ?? 0;
  }

  /**
   * Begin transaction
   */
  async beginTransaction(): Promise<void> {
    this.assertConnected();

    if (this.inTransaction) {
      throw new Error('Transaction already in progress');
    }

    this.connection = await this.pool!.getConnection();
    await this.connection.beginTransaction();
    this.inTransaction = true;
  }

  /**
   * Commit transaction
   */
  async commit(): Promise<void> {
    if (!this.inTransaction || !this.connection) {
      throw new Error('No transaction in progress');
    }

    await this.connection.commit();
    this.connection.release();
    this.connection = null;
    this.inTransaction = false;
  }

  /**
   * Rollback transaction
   */
  async rollback(): Promise<void> {
    if (!this.inTransaction || !this.connection) {
      throw new Error('No transaction in progress');
    }

    await this.connection.rollback();
    this.connection.release();
    this.connection = null;
    this.inTransaction = false;
  }

  /**
   * Get database schema
   */
  async getSchema(): Promise<DatabaseSchema> {
    this.assertConnected();

    // Get tables
    const tablesResult = await this.query<{ TABLE_NAME: string }>(
      `SELECT TABLE_NAME
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`
    );

    const tables: TableInfo[] = [];
    for (const row of tablesResult.rows) {
      const info = await this.getTableInfo(row.TABLE_NAME);
      if (info) tables.push(info);
    }

    // Get views
    const viewsResult = await this.query<{ TABLE_NAME: string }>(
      `SELECT TABLE_NAME
       FROM information_schema.VIEWS
       WHERE TABLE_SCHEMA = DATABASE()
       ORDER BY TABLE_NAME`
    );

    return {
      tables,
      views: viewsResult.rows.map((r) => r.TABLE_NAME),
    };
  }

  /**
   * Get table info
   */
  async getTableInfo(tableName: string): Promise<TableInfo | null> {
    this.assertConnected();

    // Get columns
    const columnsResult = await this.query<{
      COLUMN_NAME: string;
      DATA_TYPE: string;
      IS_NULLABLE: string;
      COLUMN_DEFAULT: string | null;
      COLUMN_KEY: string;
    }>(
      `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [tableName]
    );

    if (columnsResult.rows.length === 0) {
      return null;
    }

    // Get row count
    const countResult = await this.query<{ count: number }>(
      `SELECT COUNT(*) as count FROM ${this.escapeIdentifier(tableName)}`
    );

    const columns: ColumnInfo[] = columnsResult.rows.map((row) => ({
      name: row.COLUMN_NAME,
      type: row.DATA_TYPE,
      nullable: row.IS_NULLABLE === 'YES',
      primaryKey: row.COLUMN_KEY === 'PRI',
      defaultValue: row.COLUMN_DEFAULT,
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
    return `\`${name.replace(/`/g, '``')}\``;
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
      string: 'VARCHAR(255)',
      text: 'TEXT',
      integer: 'INT',
      bigint: 'BIGINT',
      float: 'FLOAT',
      double: 'DOUBLE',
      boolean: 'TINYINT(1)',
      date: 'DATE',
      datetime: 'DATETIME',
      json: 'JSON',
      blob: 'BLOB',
      vector: 'VECTOR', // MariaDB 11.6+ native VECTOR type
    };

    return typeMap[type.toLowerCase()] ?? type;
  }

  /**
   * Get MariaDB version
   */
  getVersion(): string {
    return this.version;
  }

  /**
   * Check if this is actually MariaDB (not MySQL)
   */
  isMariaDB(): boolean {
    return this.version.toLowerCase().includes('mariadb');
  }
}
