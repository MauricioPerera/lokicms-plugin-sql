/**
 * Row Transformer
 *
 * Transforms SQL rows to/from LokiJS documents.
 */

import type { SQLProviderType } from '../types.js';

/**
 * Field mapping
 */
export interface FieldMapping {
  /** SQL column name */
  column: string;
  /** Document field name */
  field: string;
  /** Transform function */
  transform?: (value: unknown) => unknown;
  /** Reverse transform function */
  reverseTransform?: (value: unknown) => unknown;
}

/**
 * Schema mapping
 */
export interface SchemaMapping {
  /** Table name */
  table: string;
  /** Collection name */
  collection: string;
  /** Primary key column */
  primaryKey: string;
  /** Field mappings */
  fields: FieldMapping[];
  /** Auto-generated fields (timestamps, etc.) */
  autoFields?: string[];
}

/**
 * Transformer interface
 */
export interface RowTransformer {
  /** Transform SQL row to document */
  toDocument(row: Record<string, unknown>): Record<string, unknown>;

  /** Transform document to SQL row */
  toRow(doc: Record<string, unknown>): Record<string, unknown>;

  /** Get column names */
  getColumns(): string[];

  /** Get field names */
  getFields(): string[];

  /** Get primary key column */
  getPrimaryKey(): string;
}

/**
 * Create row transformer
 */
export function createRowTransformer(
  mapping: SchemaMapping,
  providerType: SQLProviderType
): RowTransformer {
  const columnToField = new Map<string, FieldMapping>();
  const fieldToColumn = new Map<string, FieldMapping>();

  // Build lookup maps
  for (const field of mapping.fields) {
    columnToField.set(field.column, field);
    fieldToColumn.set(field.field, field);
  }

  /**
   * Transform SQL row to document
   */
  function toDocument(row: Record<string, unknown>): Record<string, unknown> {
    const doc: Record<string, unknown> = {};

    for (const [column, value] of Object.entries(row)) {
      const mapping = columnToField.get(column);

      if (mapping) {
        const transformedValue = mapping.transform
          ? mapping.transform(value)
          : transformValue(value, providerType, 'toDocument');

        doc[mapping.field] = transformedValue;
      } else {
        // No mapping, use column name as field name
        doc[column] = transformValue(value, providerType, 'toDocument');
      }
    }

    return doc;
  }

  /**
   * Transform document to SQL row
   */
  function toRow(doc: Record<string, unknown>): Record<string, unknown> {
    const row: Record<string, unknown> = {};

    for (const [field, value] of Object.entries(doc)) {
      // Skip LokiJS internal fields
      if (field.startsWith('$') || field === 'meta') {
        continue;
      }

      const mapping = fieldToColumn.get(field);

      if (mapping) {
        const transformedValue = mapping.reverseTransform
          ? mapping.reverseTransform(value)
          : transformValue(value, providerType, 'toRow');

        row[mapping.column] = transformedValue;
      } else {
        // No mapping, use field name as column name
        row[field] = transformValue(value, providerType, 'toRow');
      }
    }

    return row;
  }

  /**
   * Get column names
   */
  function getColumns(): string[] {
    return mapping.fields.map((f) => f.column);
  }

  /**
   * Get field names
   */
  function getFields(): string[] {
    return mapping.fields.map((f) => f.field);
  }

  /**
   * Get primary key column
   */
  function getPrimaryKey(): string {
    return mapping.primaryKey;
  }

  return {
    toDocument,
    toRow,
    getColumns,
    getFields,
    getPrimaryKey,
  };
}

/**
 * Transform value based on type and direction
 */
function transformValue(
  value: unknown,
  providerType: SQLProviderType,
  direction: 'toDocument' | 'toRow'
): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (direction === 'toDocument') {
    // SQL → Document transformations

    // Handle JSON strings
    if (typeof value === 'string') {
      // Try to parse as JSON if it looks like JSON
      if (
        (value.startsWith('{') && value.endsWith('}')) ||
        (value.startsWith('[') && value.endsWith(']'))
      ) {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
    }

    // Handle Buffer/Blob to base64
    if (Buffer.isBuffer(value)) {
      return value.toString('base64');
    }

    // Handle BigInt
    if (typeof value === 'bigint') {
      return Number(value);
    }

    // Handle Date
    if (value instanceof Date) {
      return value.toISOString();
    }

    return value;
  } else {
    // Document → SQL transformations

    // Handle objects/arrays to JSON
    if (typeof value === 'object' && value !== null) {
      if (Array.isArray(value) || Object.keys(value).length > 0) {
        // PostgreSQL can use native JSONB
        if (providerType === 'postgresql') {
          return JSON.stringify(value);
        }
        // Other providers store as JSON string
        return JSON.stringify(value);
      }
    }

    // Handle ISO date strings
    if (typeof value === 'string') {
      // Check if it's an ISO date string
      const dateRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
      if (dateRegex.test(value)) {
        // Keep as string for most providers
        return value;
      }
    }

    // Handle base64 to Buffer
    if (typeof value === 'string' && isBase64(value)) {
      // Only convert if explicitly needed
      return value;
    }

    return value;
  }
}

/**
 * Check if string is base64 encoded
 */
function isBase64(str: string): boolean {
  if (str.length < 16) return false;
  const base64Regex = /^[A-Za-z0-9+/]+=*$/;
  return base64Regex.test(str);
}

/**
 * Create automatic field mapping from table info
 */
export function createAutoMapping(
  table: string,
  collection: string,
  columns: Array<{ name: string; type: string; primaryKey: boolean }>
): SchemaMapping {
  const primaryKey = columns.find((c) => c.primaryKey)?.name ?? 'id';

  const fields: FieldMapping[] = columns.map((col) => ({
    column: col.name,
    field: camelCase(col.name),
    // Add type-specific transforms if needed
  }));

  return {
    table,
    collection,
    primaryKey,
    fields,
    autoFields: ['created_at', 'updated_at'],
  };
}

/**
 * Convert snake_case to camelCase
 */
function camelCase(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

/**
 * Convert camelCase to snake_case
 */
export function snakeCase(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Create transformer for LokiCMS entries
 */
export function createEntryTransformer(
  providerType: SQLProviderType,
  tablePrefix: string = 'lokicms_'
): RowTransformer {
  const mapping: SchemaMapping = {
    table: `${tablePrefix}entries`,
    collection: 'entries',
    primaryKey: 'id',
    fields: [
      { column: 'id', field: 'id' },
      { column: 'content_type', field: 'contentType' },
      { column: 'data', field: 'data' },
      { column: 'status', field: 'status' },
      { column: 'locale', field: 'locale' },
      { column: 'created_at', field: 'createdAt' },
      { column: 'updated_at', field: 'updatedAt' },
      { column: 'published_at', field: 'publishedAt' },
      { column: 'created_by', field: 'createdBy' },
      { column: 'updated_by', field: 'updatedBy' },
    ],
  };

  return createRowTransformer(mapping, providerType);
}

/**
 * Create transformer for LokiCMS content types
 */
export function createContentTypeTransformer(
  providerType: SQLProviderType,
  tablePrefix: string = 'lokicms_'
): RowTransformer {
  const mapping: SchemaMapping = {
    table: `${tablePrefix}content_types`,
    collection: 'contentTypes',
    primaryKey: 'id',
    fields: [
      { column: 'id', field: 'id' },
      { column: 'name', field: 'name' },
      { column: 'slug', field: 'slug' },
      { column: 'description', field: 'description' },
      { column: 'fields', field: 'fields' },
      { column: 'options', field: 'options' },
      { column: 'created_at', field: 'createdAt' },
      { column: 'updated_at', field: 'updatedAt' },
    ],
  };

  return createRowTransformer(mapping, providerType);
}
