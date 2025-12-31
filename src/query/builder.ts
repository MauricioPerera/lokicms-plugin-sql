/**
 * Query Builder
 *
 * Translates LokiJS-style queries to SQL for each provider.
 */

import type { SQLProviderType } from '../types.js';
import type { SQLProvider } from '../providers/base.js';

/**
 * LokiJS query operators
 */
export type LokiOperator =
  | '$eq'
  | '$ne'
  | '$gt'
  | '$gte'
  | '$lt'
  | '$lte'
  | '$in'
  | '$nin'
  | '$contains'
  | '$containsAny'
  | '$containsNone'
  | '$regex'
  | '$exists'
  | '$and'
  | '$or';

/**
 * LokiJS-style query
 */
export type LokiQuery = Record<string, unknown>;

/**
 * Sort direction
 */
export type SortDirection = 'asc' | 'desc';

/**
 * Sort options
 */
export interface SortOption {
  field: string;
  direction: SortDirection;
}

/**
 * Query options
 */
export interface QueryOptions {
  /** Fields to select */
  fields?: string[];
  /** Sort options */
  sort?: SortOption[];
  /** Limit results */
  limit?: number;
  /** Skip results */
  offset?: number;
}

/**
 * Built query result
 */
export interface BuiltQuery {
  sql: string;
  params: unknown[];
}

/**
 * Query builder interface
 */
export interface QueryBuilder {
  /** Build SELECT query */
  select(table: string, query?: LokiQuery, options?: QueryOptions): BuiltQuery;

  /** Build INSERT query */
  insert(table: string, data: Record<string, unknown>): BuiltQuery;

  /** Build UPDATE query */
  update(
    table: string,
    data: Record<string, unknown>,
    query?: LokiQuery
  ): BuiltQuery;

  /** Build DELETE query */
  delete(table: string, query?: LokiQuery): BuiltQuery;

  /** Build COUNT query */
  count(table: string, query?: LokiQuery): BuiltQuery;

  /** Escape identifier */
  escapeIdentifier(name: string): string;

  /** Get placeholder for parameter */
  getPlaceholder(index: number): string;
}

/**
 * Create query builder for a provider
 */
export function createQueryBuilder(provider: SQLProvider): QueryBuilder {
  let paramIndex = 0;

  /**
   * Reset parameter index
   */
  function resetParams(): void {
    paramIndex = 0;
  }

  /**
   * Get next placeholder
   */
  function nextPlaceholder(): string {
    return provider.getPlaceholder(paramIndex++);
  }

  /**
   * Escape identifier
   */
  function escapeIdentifier(name: string): string {
    return provider.escapeIdentifier(name);
  }

  /**
   * Get placeholder
   */
  function getPlaceholder(index: number): string {
    return provider.getPlaceholder(index);
  }

  /**
   * Build WHERE clause from LokiJS query
   */
  function buildWhere(query: LokiQuery, params: unknown[]): string {
    const conditions: string[] = [];

    for (const [key, value] of Object.entries(query)) {
      if (key === '$and') {
        const andConditions = (value as LokiQuery[]).map((q) =>
          buildWhere(q, params)
        );
        conditions.push(`(${andConditions.join(' AND ')})`);
      } else if (key === '$or') {
        const orConditions = (value as LokiQuery[]).map((q) =>
          buildWhere(q, params)
        );
        conditions.push(`(${orConditions.join(' OR ')})`);
      } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        // Operator expression
        const fieldConditions = buildFieldCondition(key, value as Record<string, unknown>, params);
        conditions.push(...fieldConditions);
      } else {
        // Simple equality
        conditions.push(`${escapeIdentifier(key)} = ${nextPlaceholder()}`);
        params.push(value);
      }
    }

    return conditions.length > 0 ? conditions.join(' AND ') : '1=1';
  }

  /**
   * Build condition for a field with operators
   */
  function buildFieldCondition(
    field: string,
    operators: Record<string, unknown>,
    params: unknown[]
  ): string[] {
    const conditions: string[] = [];
    const escapedField = escapeIdentifier(field);

    for (const [op, value] of Object.entries(operators)) {
      switch (op) {
        case '$eq':
          conditions.push(`${escapedField} = ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$ne':
          conditions.push(`${escapedField} != ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$gt':
          conditions.push(`${escapedField} > ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$gte':
          conditions.push(`${escapedField} >= ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$lt':
          conditions.push(`${escapedField} < ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$lte':
          conditions.push(`${escapedField} <= ${nextPlaceholder()}`);
          params.push(value);
          break;

        case '$in':
          if (Array.isArray(value) && value.length > 0) {
            const placeholders = value.map(() => nextPlaceholder()).join(', ');
            conditions.push(`${escapedField} IN (${placeholders})`);
            params.push(...value);
          } else {
            conditions.push('1=0'); // Empty IN is always false
          }
          break;

        case '$nin':
          if (Array.isArray(value) && value.length > 0) {
            const placeholders = value.map(() => nextPlaceholder()).join(', ');
            conditions.push(`${escapedField} NOT IN (${placeholders})`);
            params.push(...value);
          }
          // Empty NOT IN is always true, so no condition needed
          break;

        case '$contains':
          // For JSON arrays or text LIKE
          if (provider.type === 'postgresql') {
            conditions.push(`${escapedField} @> ${nextPlaceholder()}::jsonb`);
            params.push(JSON.stringify([value]));
          } else {
            conditions.push(`${escapedField} LIKE ${nextPlaceholder()}`);
            params.push(`%${value}%`);
          }
          break;

        case '$containsAny':
          if (Array.isArray(value) && value.length > 0) {
            if (provider.type === 'postgresql') {
              conditions.push(`${escapedField} ?| ${nextPlaceholder()}`);
              params.push(value);
            } else {
              // Fallback: OR of LIKE conditions
              const likeConditions = value.map(() => {
                const ph = nextPlaceholder();
                return `${escapedField} LIKE ${ph}`;
              });
              conditions.push(`(${likeConditions.join(' OR ')})`);
              for (const v of value) {
                params.push(`%${v}%`);
              }
            }
          }
          break;

        case '$regex':
          if (provider.type === 'postgresql') {
            conditions.push(`${escapedField} ~ ${nextPlaceholder()}`);
          } else if (provider.type === 'mysql' || provider.type === 'mariadb') {
            conditions.push(`${escapedField} REGEXP ${nextPlaceholder()}`);
          } else {
            // SQLite with LIKE fallback
            conditions.push(`${escapedField} LIKE ${nextPlaceholder()}`);
          }
          params.push(value);
          break;

        case '$exists':
          if (value) {
            conditions.push(`${escapedField} IS NOT NULL`);
          } else {
            conditions.push(`${escapedField} IS NULL`);
          }
          break;

        default:
          // Unknown operator, treat as nested object for JSON
          if (provider.type === 'postgresql') {
            conditions.push(`${escapedField} @> ${nextPlaceholder()}::jsonb`);
            params.push(JSON.stringify({ [op]: value }));
          }
      }
    }

    return conditions;
  }

  /**
   * Build ORDER BY clause
   */
  function buildOrderBy(sort: SortOption[]): string {
    if (sort.length === 0) return '';

    const clauses = sort.map((s) => {
      const dir = s.direction === 'desc' ? 'DESC' : 'ASC';
      return `${escapeIdentifier(s.field)} ${dir}`;
    });

    return ` ORDER BY ${clauses.join(', ')}`;
  }

  /**
   * Build SELECT query
   */
  function select(
    table: string,
    query: LokiQuery = {},
    options: QueryOptions = {}
  ): BuiltQuery {
    resetParams();
    const params: unknown[] = [];

    // Fields
    const fields =
      options.fields && options.fields.length > 0
        ? options.fields.map((f) => escapeIdentifier(f)).join(', ')
        : '*';

    // WHERE
    const where = buildWhere(query, params);

    // ORDER BY
    const orderBy = options.sort ? buildOrderBy(options.sort) : '';

    // LIMIT/OFFSET
    let limitOffset = '';
    if (options.limit !== undefined) {
      limitOffset += ` LIMIT ${nextPlaceholder()}`;
      params.push(options.limit);
    }
    if (options.offset !== undefined) {
      limitOffset += ` OFFSET ${nextPlaceholder()}`;
      params.push(options.offset);
    }

    const sql = `SELECT ${fields} FROM ${escapeIdentifier(table)} WHERE ${where}${orderBy}${limitOffset}`;

    return { sql, params };
  }

  /**
   * Build INSERT query
   */
  function insert(table: string, data: Record<string, unknown>): BuiltQuery {
    resetParams();
    const params: unknown[] = [];

    const columns: string[] = [];
    const placeholders: string[] = [];

    for (const [key, value] of Object.entries(data)) {
      columns.push(escapeIdentifier(key));
      placeholders.push(nextPlaceholder());
      params.push(value);
    }

    const sql = `INSERT INTO ${escapeIdentifier(table)} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`;

    return { sql, params };
  }

  /**
   * Build UPDATE query
   */
  function update(
    table: string,
    data: Record<string, unknown>,
    query: LokiQuery = {}
  ): BuiltQuery {
    resetParams();
    const params: unknown[] = [];

    const setClauses: string[] = [];

    for (const [key, value] of Object.entries(data)) {
      setClauses.push(`${escapeIdentifier(key)} = ${nextPlaceholder()}`);
      params.push(value);
    }

    const where = buildWhere(query, params);

    const sql = `UPDATE ${escapeIdentifier(table)} SET ${setClauses.join(', ')} WHERE ${where}`;

    return { sql, params };
  }

  /**
   * Build DELETE query
   */
  function deleteQuery(table: string, query: LokiQuery = {}): BuiltQuery {
    resetParams();
    const params: unknown[] = [];

    const where = buildWhere(query, params);

    const sql = `DELETE FROM ${escapeIdentifier(table)} WHERE ${where}`;

    return { sql, params };
  }

  /**
   * Build COUNT query
   */
  function count(table: string, query: LokiQuery = {}): BuiltQuery {
    resetParams();
    const params: unknown[] = [];

    const where = buildWhere(query, params);

    const sql = `SELECT COUNT(*) as count FROM ${escapeIdentifier(table)} WHERE ${where}`;

    return { sql, params };
  }

  return {
    select,
    insert,
    update,
    delete: deleteQuery,
    count,
    escapeIdentifier,
    getPlaceholder,
  };
}

/**
 * Create query builder from provider type
 */
export function createQueryBuilderForType(
  _type: SQLProviderType
): (provider: SQLProvider) => QueryBuilder {
  return (provider: SQLProvider) => createQueryBuilder(provider);
}
