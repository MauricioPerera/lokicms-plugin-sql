/**
 * Sync Engine
 *
 * Synchronizes data from external readonly sources to LokiJS collections.
 */

import type {
  TableMapping,
  SyncResult,
  ImportOptions,
  PluginLogger,
} from '../types.js';
import type { SourceManager } from './source-manager.js';

/**
 * LokiJS collection interface (minimal)
 */
interface LokiCollection<T = Record<string, unknown>> {
  insert(doc: T): T;
  update(doc: T): T;
  findOne(query: object): T | null;
  find(query?: object): T[];
  remove(doc: T | T[]): void;
  clear(): void;
  count(): number;
}

/**
 * LokiJS database interface (minimal)
 */
interface LokiDatabase {
  getCollection<T>(name: string): LokiCollection<T> | null;
  addCollection<T>(name: string, options?: object): LokiCollection<T>;
}

/**
 * Sync job
 */
interface SyncJob {
  source: string;
  table: string;
  collection: string;
  intervalMinutes: number;
  lastRun?: number;
  nextRun?: number;
  running: boolean;
}

/**
 * Sync engine interface
 */
export interface SyncEngine {
  /** Import data from a source */
  import(options: ImportOptions): Promise<SyncResult>;

  /** Import a specific table */
  importTable(
    source: string,
    table: string,
    mapping: TableMapping,
    fullRefresh?: boolean
  ): Promise<SyncResult>;

  /** Sync all configured sources */
  syncAll(): Promise<SyncResult[]>;

  /** Sync a specific source */
  sync(source: string): Promise<SyncResult[]>;

  /** Start auto-sync for a source */
  startAutoSync(source: string): void;

  /** Stop auto-sync for a source */
  stopAutoSync(source: string): void;

  /** Get sync jobs */
  getJobs(): SyncJob[];

  /** Get last sync time */
  getLastSync(source: string): number | undefined;
}

/**
 * Create sync engine
 */
export function createSyncEngine(
  sourceManager: SourceManager,
  lokiDb: LokiDatabase,
  logger: PluginLogger,
  options?: {
    batchSize?: number;
    defaultSyncInterval?: number;
  }
): SyncEngine {
  const batchSize = options?.batchSize ?? 1000;
  const defaultSyncInterval = options?.defaultSyncInterval ?? 60; // minutes

  const syncJobs = new Map<string, SyncJob>();
  const syncIntervals = new Map<string, NodeJS.Timeout>();
  const lastSyncTimes = new Map<string, number>();

  /**
   * Import data from a source
   */
  async function importData(importOptions: ImportOptions): Promise<SyncResult> {
    const { source, table, fullRefresh = false } = importOptions;

    const managedSource = sourceManager.getSource(source);
    if (!managedSource) {
      return {
        success: false,
        source,
        table: table ?? '*',
        collection: '',
        inserted: 0,
        updated: 0,
        deleted: 0,
        errors: [`Source '${source}' not found`],
        duration: 0,
      };
    }

    const config = managedSource.config;

    // If specific table, import just that
    if (table && config.tables[table]) {
      return importTable(source, table, config.tables[table], fullRefresh);
    }

    // Import all tables
    const results: SyncResult[] = [];
    for (const [tableName, mapping] of Object.entries(config.tables)) {
      if (!table || tableName === table) {
        const result = await importTable(source, tableName, mapping, fullRefresh);
        results.push(result);
      }
    }

    // Aggregate results
    return {
      success: results.every((r) => r.success),
      source,
      table: table ?? '*',
      collection: results.map((r) => r.collection).join(', '),
      inserted: results.reduce((sum, r) => sum + r.inserted, 0),
      updated: results.reduce((sum, r) => sum + r.updated, 0),
      deleted: results.reduce((sum, r) => sum + r.deleted, 0),
      errors: results.flatMap((r) => r.errors),
      duration: results.reduce((sum, r) => sum + r.duration, 0),
    };
  }

  /**
   * Import a specific table
   */
  async function importTable(
    source: string,
    table: string,
    mapping: TableMapping,
    fullRefresh = false
  ): Promise<SyncResult> {
    const startTime = Date.now();
    const result: SyncResult = {
      success: false,
      source,
      table,
      collection: mapping.collection,
      inserted: 0,
      updated: 0,
      deleted: 0,
      errors: [],
      duration: 0,
    };

    const provider = sourceManager.getProvider(source);
    if (!provider || !provider.isConnected()) {
      result.errors.push(`Source '${source}' not connected`);
      result.duration = Date.now() - startTime;
      return result;
    }

    try {
      // Get or create LokiJS collection
      let collection = lokiDb.getCollection<Record<string, unknown>>(mapping.collection);
      if (!collection) {
        collection = lokiDb.addCollection<Record<string, unknown>>(mapping.collection, {
          indices: [mapping.primaryKey ?? 'id'],
        });
      }

      // Full refresh: clear collection first
      if (fullRefresh) {
        const existingCount = collection.count();
        collection.clear();
        result.deleted = existingCount;
      }

      // Build query
      const columns = mapping.columns?.join(', ') ?? '*';
      const whereClause = mapping.where ? ` WHERE ${mapping.where}` : '';
      const sql = `SELECT ${columns} FROM ${provider.escapeIdentifier(table)}${whereClause}`;

      // Fetch data in batches
      let offset = 0;
      let hasMore = true;

      while (hasMore) {
        const batchSql = `${sql} LIMIT ${batchSize} OFFSET ${offset}`;
        const batchResult = await provider.query<Record<string, unknown>>(batchSql);

        if (batchResult.rows.length === 0) {
          hasMore = false;
          break;
        }

        for (const row of batchResult.rows) {
          // Apply transform if provided
          const doc = mapping.transform ? mapping.transform(row) : row;

          // Get primary key value
          const pkField = mapping.primaryKey ?? 'id';
          const pkValue = doc[pkField];

          if (pkValue === undefined) {
            result.errors.push(`Row missing primary key '${pkField}'`);
            continue;
          }

          // Check if exists
          const existing = collection.findOne({ [pkField]: pkValue });

          if (existing) {
            // Update
            Object.assign(existing, doc);
            collection.update(existing);
            result.updated++;
          } else {
            // Insert
            collection.insert(doc);
            result.inserted++;
          }
        }

        offset += batchSize;

        if (batchResult.rows.length < batchSize) {
          hasMore = false;
        }
      }

      result.success = true;
      lastSyncTimes.set(`${source}:${table}`, Date.now());

      logger.info(
        `Imported ${result.inserted} inserted, ${result.updated} updated from ${source}.${table} to ${mapping.collection}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(message);
      logger.error(`Import failed for ${source}.${table}: ${message}`);
    }

    result.duration = Date.now() - startTime;
    return result;
  }

  /**
   * Sync all sources
   */
  async function syncAll(): Promise<SyncResult[]> {
    const results: SyncResult[] = [];

    for (const source of sourceManager.getAllSources()) {
      if (source.config.autoSync) {
        const sourceResults = await sync(source.name);
        results.push(...sourceResults);
      }
    }

    return results;
  }

  /**
   * Sync a specific source
   */
  async function sync(sourceName: string): Promise<SyncResult[]> {
    const source = sourceManager.getSource(sourceName);
    if (!source) {
      return [{
        success: false,
        source: sourceName,
        table: '*',
        collection: '',
        inserted: 0,
        updated: 0,
        deleted: 0,
        errors: [`Source '${sourceName}' not found`],
        duration: 0,
      }];
    }

    const results: SyncResult[] = [];

    for (const [tableName, mapping] of Object.entries(source.config.tables)) {
      const result = await importTable(sourceName, tableName, mapping, false);
      results.push(result);
    }

    return results;
  }

  /**
   * Start auto-sync for a source
   */
  function startAutoSync(sourceName: string): void {
    const source = sourceManager.getSource(sourceName);
    if (!source) {
      logger.warn(`Cannot start auto-sync: source '${sourceName}' not found`);
      return;
    }

    // Stop existing sync if running
    stopAutoSync(sourceName);

    // Create sync jobs for each table
    for (const [tableName, mapping] of Object.entries(source.config.tables)) {
      const jobKey = `${sourceName}:${tableName}`;
      const interval = mapping.syncInterval ?? defaultSyncInterval;

      syncJobs.set(jobKey, {
        source: sourceName,
        table: tableName,
        collection: mapping.collection,
        intervalMinutes: interval,
        running: false,
        nextRun: Date.now() + interval * 60 * 1000,
      });
    }

    // Start interval
    const interval = setInterval(async () => {
      const now = Date.now();

      for (const [jobKey, job] of syncJobs) {
        if (!job.running && job.nextRun && now >= job.nextRun) {
          job.running = true;

          try {
            const mapping = source.config.tables[job.table];
            if (mapping) {
              await importTable(job.source, job.table, mapping, false);
              job.lastRun = Date.now();
            }
          } catch (error) {
            logger.error(`Auto-sync failed for ${jobKey}: ${error}`);
          } finally {
            job.running = false;
            job.nextRun = Date.now() + job.intervalMinutes * 60 * 1000;
          }
        }
      }
    }, 60 * 1000); // Check every minute

    syncIntervals.set(sourceName, interval);
    logger.info(`Started auto-sync for source: ${sourceName}`);
  }

  /**
   * Stop auto-sync for a source
   */
  function stopAutoSync(sourceName: string): void {
    const interval = syncIntervals.get(sourceName);
    if (interval) {
      clearInterval(interval);
      syncIntervals.delete(sourceName);
    }

    // Remove jobs for this source
    for (const jobKey of syncJobs.keys()) {
      if (jobKey.startsWith(`${sourceName}:`)) {
        syncJobs.delete(jobKey);
      }
    }

    logger.info(`Stopped auto-sync for source: ${sourceName}`);
  }

  /**
   * Get sync jobs
   */
  function getJobs(): SyncJob[] {
    return Array.from(syncJobs.values());
  }

  /**
   * Get last sync time
   */
  function getLastSync(source: string): number | undefined {
    // Find most recent sync for this source
    let lastSync: number | undefined;

    for (const [key, time] of lastSyncTimes) {
      if (key.startsWith(`${source}:`)) {
        if (!lastSync || time > lastSync) {
          lastSync = time;
        }
      }
    }

    return lastSync;
  }

  return {
    import: importData,
    importTable,
    syncAll,
    sync,
    startAutoSync,
    stopAutoSync,
    getJobs,
    getLastSync,
  };
}
