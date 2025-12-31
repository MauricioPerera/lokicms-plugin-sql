/**
 * SQL Providers Index
 *
 * Factory for creating database providers.
 */

import type { SQLProviderType, ConnectionMode, ConnectionConfig, PluginLogger } from '../types.js';
import type { SQLProvider, BaseProviderOptions } from './base.js';

/**
 * Provider registry
 */
const providerRegistry = new Map<SQLProviderType, () => Promise<new (options: BaseProviderOptions) => SQLProvider>>();

/**
 * Register PostgreSQL provider (lazy load)
 */
providerRegistry.set('postgresql', async () => {
  const { PostgreSQLProvider } = await import('./postgresql.js');
  return PostgreSQLProvider;
});

/**
 * Register MySQL provider (lazy load)
 */
providerRegistry.set('mysql', async () => {
  const { MySQLProvider } = await import('./mysql.js');
  return MySQLProvider;
});

/**
 * Register MariaDB provider (lazy load)
 */
providerRegistry.set('mariadb', async () => {
  const { MariaDBProvider } = await import('./mariadb.js');
  return MariaDBProvider;
});

/**
 * Register SQLite provider (lazy load)
 */
providerRegistry.set('sqlite', async () => {
  const { SQLiteProvider } = await import('./sqlite.js');
  return SQLiteProvider;
});

/**
 * Create a provider instance
 */
export async function createProvider(
  type: SQLProviderType,
  mode: ConnectionMode,
  connection: ConnectionConfig,
  logger: PluginLogger,
  tablePrefix?: string
): Promise<SQLProvider> {
  const factory = providerRegistry.get(type);

  if (!factory) {
    throw new Error(`Unknown provider type: ${type}. Supported: ${Array.from(providerRegistry.keys()).join(', ')}`);
  }

  try {
    const ProviderClass = await factory();
    return new ProviderClass({
      type,
      mode,
      connection,
      logger,
      tablePrefix,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to create ${type} provider: ${message}`);
  }
}

/**
 * Check if a provider type is supported
 */
export function isProviderSupported(type: string): type is SQLProviderType {
  return providerRegistry.has(type as SQLProviderType);
}

/**
 * Get list of supported providers
 */
export function getSupportedProviders(): SQLProviderType[] {
  return Array.from(providerRegistry.keys());
}

// Re-export types
export type { SQLProvider, BaseProviderOptions } from './base.js';
export { BaseProvider } from './base.js';
