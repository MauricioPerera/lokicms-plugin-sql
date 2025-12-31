/**
 * Source Manager
 *
 * Manages multiple data sources with connection pooling and health monitoring.
 */

import type {
  SourceConfig,
  SQLProviderType,
  ConnectionMode,
  ConnectionConfig,
  ProviderStatus,
  PluginLogger,
} from '../types.js';
import { createProvider, SQLProvider } from '../providers/index.js';

/**
 * Managed source
 */
export interface ManagedSource {
  name: string;
  config: SourceConfig;
  provider: SQLProvider;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  lastConnected?: number;
  lastHealthCheck?: number;
}

/**
 * Source manager interface
 */
export interface SourceManager {
  /** Add a source */
  addSource(config: SourceConfig): Promise<void>;

  /** Remove a source */
  removeSource(name: string): Promise<void>;

  /** Get a source by name */
  getSource(name: string): ManagedSource | undefined;

  /** Get all sources */
  getAllSources(): ManagedSource[];

  /** Get source provider */
  getProvider(name: string): SQLProvider | undefined;

  /** Connect to a source */
  connect(name: string): Promise<void>;

  /** Disconnect from a source */
  disconnect(name: string): Promise<void>;

  /** Connect to all sources */
  connectAll(): Promise<void>;

  /** Disconnect from all sources */
  disconnectAll(): Promise<void>;

  /** Get source status */
  getStatus(name: string): Promise<ProviderStatus | null>;

  /** Get all statuses */
  getAllStatuses(): Promise<Map<string, ProviderStatus>>;

  /** Health check all sources */
  healthCheck(): Promise<Map<string, boolean>>;

  /** Set primary source */
  setPrimary(
    provider: SQLProviderType,
    mode: ConnectionMode,
    connection: ConnectionConfig
  ): Promise<void>;

  /** Get primary provider */
  getPrimary(): SQLProvider | undefined;
}

/**
 * Create source manager
 */
export function createSourceManager(
  logger: PluginLogger,
  tablePrefix?: string
): SourceManager {
  const sources = new Map<string, ManagedSource>();
  let primaryProvider: SQLProvider | undefined;

  /**
   * Add a source
   */
  async function addSource(config: SourceConfig): Promise<void> {
    if (sources.has(config.name)) {
      throw new Error(`Source '${config.name}' already exists`);
    }

    logger.info(`Adding source: ${config.name} (${config.provider})`);

    const provider = await createProvider(
      config.provider,
      config.mode,
      config.connection,
      logger,
      tablePrefix
    );

    sources.set(config.name, {
      name: config.name,
      config,
      provider,
      status: 'disconnected',
    });
  }

  /**
   * Remove a source
   */
  async function removeSource(name: string): Promise<void> {
    const source = sources.get(name);

    if (!source) {
      throw new Error(`Source '${name}' not found`);
    }

    // Disconnect if connected
    if (source.provider.isConnected()) {
      await source.provider.disconnect();
    }

    sources.delete(name);
    logger.info(`Removed source: ${name}`);
  }

  /**
   * Get a source
   */
  function getSource(name: string): ManagedSource | undefined {
    return sources.get(name);
  }

  /**
   * Get all sources
   */
  function getAllSources(): ManagedSource[] {
    return Array.from(sources.values());
  }

  /**
   * Get provider
   */
  function getProvider(name: string): SQLProvider | undefined {
    return sources.get(name)?.provider;
  }

  /**
   * Connect to a source
   */
  async function connect(name: string): Promise<void> {
    const source = sources.get(name);

    if (!source) {
      throw new Error(`Source '${name}' not found`);
    }

    if (source.status === 'connected') {
      return;
    }

    source.status = 'connecting';

    try {
      await source.provider.connect();
      source.status = 'connected';
      source.lastConnected = Date.now();
      source.error = undefined;
      logger.info(`Connected to source: ${name}`);
    } catch (error) {
      source.status = 'error';
      source.error = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to connect to source ${name}: ${source.error}`);
      throw error;
    }
  }

  /**
   * Disconnect from a source
   */
  async function disconnect(name: string): Promise<void> {
    const source = sources.get(name);

    if (!source) {
      throw new Error(`Source '${name}' not found`);
    }

    if (source.status === 'disconnected') {
      return;
    }

    try {
      await source.provider.disconnect();
      source.status = 'disconnected';
      logger.info(`Disconnected from source: ${name}`);
    } catch (error) {
      logger.error(`Error disconnecting from source ${name}: ${error}`);
      throw error;
    }
  }

  /**
   * Connect to all sources
   */
  async function connectAll(): Promise<void> {
    const promises = Array.from(sources.keys()).map(async (name) => {
      try {
        await connect(name);
      } catch {
        // Logged in connect()
      }
    });

    await Promise.all(promises);
  }

  /**
   * Disconnect from all sources
   */
  async function disconnectAll(): Promise<void> {
    const promises = Array.from(sources.keys()).map(async (name) => {
      try {
        await disconnect(name);
      } catch {
        // Logged in disconnect()
      }
    });

    await Promise.all(promises);

    // Also disconnect primary
    if (primaryProvider?.isConnected()) {
      await primaryProvider.disconnect();
    }
  }

  /**
   * Get source status
   */
  async function getStatus(name: string): Promise<ProviderStatus | null> {
    const source = sources.get(name);

    if (!source) {
      return null;
    }

    if (source.provider.isConnected()) {
      return source.provider.getStatus();
    }

    return {
      connected: false,
      provider: source.config.provider,
      mode: source.config.mode,
      capabilities: {
        json: false,
        vectors: false,
        fullText: false,
        transactions: false,
      },
      error: source.error,
    };
  }

  /**
   * Get all statuses
   */
  async function getAllStatuses(): Promise<Map<string, ProviderStatus>> {
    const statuses = new Map<string, ProviderStatus>();

    for (const name of sources.keys()) {
      const status = await getStatus(name);
      if (status) {
        statuses.set(name, status);
      }
    }

    return statuses;
  }

  /**
   * Health check all sources
   */
  async function healthCheck(): Promise<Map<string, boolean>> {
    const results = new Map<string, boolean>();

    for (const [name, source] of sources) {
      try {
        if (source.provider.isConnected()) {
          // Try a simple query
          await source.provider.query('SELECT 1');
          results.set(name, true);
          source.lastHealthCheck = Date.now();
        } else {
          results.set(name, false);
        }
      } catch {
        results.set(name, false);
        source.status = 'error';
      }
    }

    return results;
  }

  /**
   * Set primary source
   */
  async function setPrimary(
    provider: SQLProviderType,
    mode: ConnectionMode,
    connection: ConnectionConfig
  ): Promise<void> {
    // Disconnect existing primary
    if (primaryProvider?.isConnected()) {
      await primaryProvider.disconnect();
    }

    // Create new primary
    primaryProvider = await createProvider(
      provider,
      mode,
      connection,
      logger,
      tablePrefix
    );

    await primaryProvider.connect();
    logger.info(`Primary source set: ${provider} (${mode})`);
  }

  /**
   * Get primary provider
   */
  function getPrimary(): SQLProvider | undefined {
    return primaryProvider;
  }

  return {
    addSource,
    removeSource,
    getSource,
    getAllSources,
    getProvider,
    connect,
    disconnect,
    connectAll,
    disconnectAll,
    getStatus,
    getAllStatuses,
    healthCheck,
    setPrimary,
    getPrimary,
  };
}
