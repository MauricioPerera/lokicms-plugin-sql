/**
 * Federation Layer Index
 *
 * Data federation components for multi-source management.
 */

export { createSourceManager } from './source-manager.js';
export type { SourceManager, ManagedSource } from './source-manager.js';

export { createSyncEngine } from './sync-engine.js';
export type { SyncEngine } from './sync-engine.js';

export { createCacheLayer } from './cache-layer.js';
export type { CacheLayer } from './cache-layer.js';
