/**
 * PostgreSQL Provider
 *
 * PostgreSQL database provider with pgvector support detection.
 */

import type {
  PostgreSQLConnectionConfig,
  ProviderCapabilities,
  QueryResult,
  DatabaseSchema,
  TableInfo,
  ColumnInfo,
} from '../types.js';
import { BaseProvider, BaseProviderOptions } from './base.js';

// Dynamic import for pg
let pg: typeof import('pg') | null = null;

async function getPg(): Promise<typeof import('pg')> {
  if (!pg) {
    try {
      pg = await import('pg');
    } catch {
      throw new Error(
        'pg package not installed. Install with: npm install pg'
      );
    }
  }
  return pg;
}

/**
 * PostgreSQL Provider
 */
export class PostgreSQLProvider extends BaseProvider {
  private pool: import('pg').Pool | null = null;
  private client: import('pg').PoolClient | null = null;
  private capabilities: ProviderCapabilities | null = null;

  constructor(options: BaseProviderOptions) {
    super({ ...options, type: 'postgresql' });
  }

  /**
   * Connect to PostgreSQL
   */
  async connect(): Promise<void> {
    if (this.connected) return;

    const { Pool } = await getPg();
    const config = this.config as PostgreSQLConnectionConfig;

    this.pool = new Pool({
      connectionString: config.connectionString,
      host: config.host,
      port: config.port ?? 5432,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    // Test connection
    const testClient = await this.pool.connect();
    testClient.release();

    this.connected = true;
    this.logger.info('PostgreSQL connected');

    // Detect capabilities
    this.capabilities = await this.detectCapabilities();
  }

  /**
   * Disconnect from PostgreSQL
   */
  async disconnect(): Promise<void> {
    if (this.client) {
      this.client.release();
      this.client = null;
    }

    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }

    this.connected = false;
    this.logger.info('PostgreSQL disconnected');
  }

  /**
   * Detect database capabilities
   */
  private async detectCapabilities(): Promise<ProviderCapabilities> {
    const caps: ProviderCapabilities = {
      json: true, // PostgreSQL has native JSONB
      vectors: false,
      fullText: true,
      fullTextMethod: 'tsvector',
      transactions: true,
    };

    // Check for pgvector extension
    try {
      const result = await this.query<{ extversion: string }>(
        "SELECT extversion FROM pg_extension WHERE extname = 'vector'"
      );
      if (result.rows.length > 0) {
        caps.vectors = true;
        caps.vectorInfo = `pgvector ${result.rows[0].extversion}`;
      }
    } catch {
      // Extension not available
    }

    // Get max connections
    try {
      const result = await this.query<{ max_connections: string }>(
        'SHOW max_connections'
      );
      if (result.rows.length > 0) {
        caps.maxConnections = parseInt(result.rows[0].max_connections, 10);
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

    const client = this.client ?? this.pool!;
    const result = await client.query(sql, params);

    return {
      rows: result.rows as T[],
      rowCount: result.rowCount ?? 0,
      fields: result.fields?.map((f: { name: string; dataTypeID: number }) => ({
        name: f.name,
        dataType: String(f.dataTypeID),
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

    const client = this.client ?? this.pool!;
    const result = await client.query(sql, params);
    return result.rowCount ?? 0;
  }

  /**
   * Begin transaction
   */
  async beginTransaction(): Promise<void> {
    this.assertConnected();

    if (this.inTransaction) {
      throw new Error('Transaction already in progress');
    }

    this.client = await this.pool!.connect();
    await this.client.query('BEGIN');
    this.inTransaction = true;
  }

  /**
   * Commit transaction
   */
  async commit(): Promise<void> {
    if (!this.inTransaction || !this.client) {
      throw new Error('No transaction in progress');
    }

    await this.client.query('COMMIT');
    this.client.release();
    this.client = null;
    this.inTransaction = false;
  }

  /**
   * Rollback transaction
   */
  async rollback(): Promise<void> {
    if (!this.inTransaction || !this.client) {
      throw new Error('No transaction in progress');
    }

    await this.client.query('ROLLBACK');
    this.client.release();
    this.client = null;
    this.inTransaction = false;
  }

  /**
   * Get database schema
   */
  async getSchema(): Promise<DatabaseSchema> {
    this.assertConnected();

    // Get tables
    const tablesResult = await this.query<{ table_name: string; table_schema: string }>(
      `SELECT table_name, table_schema
       FROM information_schema.tables
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
       AND table_type = 'BASE TABLE'
       ORDER BY table_schema, table_name`
    );

    const tables: TableInfo[] = [];
    for (const row of tablesResult.rows) {
      const info = await this.getTableInfo(row.table_name, row.table_schema);
      if (info) tables.push(info);
    }

    // Get views
    const viewsResult = await this.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.views
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
       ORDER BY table_name`
    );

    return {
      tables,
      views: viewsResult.rows.map((r) => r.table_name),
    };
  }

  /**
   * Get table info
   */
  async getTableInfo(tableName: string, schema = 'public'): Promise<TableInfo | null> {
    this.assertConnected();

    // Get columns
    const columnsResult = await this.query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_name = $1 AND table_schema = $2
       ORDER BY ordinal_position`,
      [tableName, schema]
    );

    if (columnsResult.rows.length === 0) {
      return null;
    }

    // Get primary key columns
    const pkResult = await this.query<{ column_name: string }>(
      `SELECT a.attname as column_name
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = $2 AND i.indisprimary`,
      [tableName, schema]
    );

    const pkColumns = new Set(pkResult.rows.map((r) => r.column_name));

    // Get row count estimate
    const countResult = await this.query<{ estimate: number }>(
      `SELECT reltuples::bigint as estimate
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = $2`,
      [tableName, schema]
    );

    const columns: ColumnInfo[] = columnsResult.rows.map((row) => ({
      name: row.column_name,
      type: row.data_type,
      nullable: row.is_nullable === 'YES',
      primaryKey: pkColumns.has(row.column_name),
      defaultValue: row.column_default,
    }));

    return {
      name: tableName,
      schema,
      columns,
      rowCount: countResult.rows[0]?.estimate ?? 0,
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
  getPlaceholder(index: number): string {
    return `$${index + 1}`;
  }

  /**
   * Map column type
   */
  protected override mapColumnType(type: string): string {
    const typeMap: Record<string, string> = {
      string: 'VARCHAR(255)',
      text: 'TEXT',
      integer: 'INTEGER',
      bigint: 'BIGINT',
      float: 'REAL',
      double: 'DOUBLE PRECISION',
      boolean: 'BOOLEAN',
      date: 'DATE',
      datetime: 'TIMESTAMP WITH TIME ZONE',
      json: 'JSONB',
      blob: 'BYTEA',
      vector: 'vector', // pgvector type
    };

    return typeMap[type.toLowerCase()] ?? type;
  }

  /**
   * Enable pgvector extension
   */
  async enableVectors(): Promise<boolean> {
    this.assertConnected();
    this.assertWritable();

    try {
      await this.execute('CREATE EXTENSION IF NOT EXISTS vector');
      this.capabilities = await this.detectCapabilities();
      return this.capabilities.vectors;
    } catch (error) {
      this.logger.error(`Failed to enable pgvector: ${error}`);
      return false;
    }
  }
}
