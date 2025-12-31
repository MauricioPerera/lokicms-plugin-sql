# lokicms-plugin-sql

Universal SQL adapter for LokiCMS with multi-database support, data federation, split storage, and vector capabilities.

## Features

- **Multi-Database Support**: PostgreSQL, MySQL, MariaDB, SQLite
- **Data Federation**: Import from readonly external databases into LokiJS
- **Split Storage**: Use different databases for different purposes (e.g., MySQL for data, SQLite for vectors)
- **Vector Search**: Native support across all providers (pgvector, MySQL 9+, MariaDB 11.6+, sqlite-vec)
- **LokiJS Cache Layer**: In-memory caching with TTL support
- **15 MCP Tools**: Full control via Model Context Protocol

## Installation

```bash
npm install lokicms-plugin-sql
```

### Optional Dependencies

```bash
# For MySQL/MariaDB support
npm install mysql2

# For SQLite support
npm install better-sqlite3
```

## Usage

```typescript
import sqlPlugin from 'lokicms-plugin-sql';

const cms = createLokiCMS({
  plugins: [sqlPlugin],
  sql: {
    // Primary read/write database
    primary: {
      provider: 'postgresql',
      mode: 'readwrite',
      connection: {
        connectionString: process.env.DATABASE_URL,
      },
    },

    // External readonly sources for federation
    sources: [
      {
        name: 'legacy',
        provider: 'mysql',
        mode: 'readonly',
        connection: {
          host: 'legacy-db.example.com',
          database: 'legacy_data',
          user: 'readonly',
          password: process.env.LEGACY_DB_PASSWORD,
        },
        tables: {
          users: { collection: 'legacyUsers', syncInterval: 60 },
          products: { collection: 'legacyProducts', syncInterval: 30 },
        },
        autoSync: true,
      },
    ],

    // Vector storage configuration
    vectors: {
      provider: 'postgresql', // Can be different from primary
      dimensions: 384,
      enableIndex: true,
    },

    // Cache configuration
    cache: {
      enabled: true,
      ttlMinutes: 60,
    },
  },
});
```

## MCP Tools

| Tool | Description |
|------|-------------|
| `sql_status` | Get status of all SQL connections |
| `sql_connect` | Connect to a configured source |
| `sql_disconnect` | Disconnect from a source |
| `sql_sources` | List all configured sources |
| `sql_import` | Import data from readonly source |
| `sql_sync` | Sync data with sources |
| `sql_query` | Execute SQL query |
| `sql_search` | Full-text search |
| `sql_vector_search` | Semantic vector search |
| `sql_vector_index` | Manage vector indexes |
| `sql_cache_status` | Get cache statistics |
| `sql_cache_clear` | Clear cache entries |
| `sql_schema` | View database schema |
| `sql_map_table` | Map table to LokiJS collection |
| `sql_configure` | Configure sources and settings |

## Vector Support by Provider

| Provider | Native Support | Min Version | Index Type |
|----------|---------------|-------------|------------|
| PostgreSQL | pgvector extension | 11+ | HNSW, IVFFlat |
| MySQL | VECTOR type | 9.0+ | - |
| MariaDB | VECTOR type | 11.6+ | HNSW |
| SQLite | sqlite-vec extension | 3.41+ | - |
| LokiJS | In-memory | - | Linear scan |

## Configuration

### Primary Database

```typescript
primary: {
  provider: 'postgresql' | 'mysql' | 'mariadb' | 'sqlite',
  mode: 'readwrite' | 'readonly',
  connection: ConnectionConfig,
}
```

### Source (Federation)

```typescript
sources: [{
  name: string,
  provider: 'postgresql' | 'mysql' | 'mariadb' | 'sqlite',
  mode: 'readonly',
  connection: ConnectionConfig,
  tables: {
    [tableName]: {
      collection: string,       // Target LokiJS collection
      syncInterval?: number,    // Minutes between syncs
      primaryKey?: string,      // Default: 'id'
      columns?: string[],       // Columns to select
      where?: string,           // Filter clause
      transform?: (row) => row, // Transform function
    }
  },
  autoSync?: boolean,
}]
```

### Connection Configurations

**PostgreSQL:**
```typescript
{
  connectionString?: string,
  host?: string,
  port?: number,      // Default: 5432
  database?: string,
  user?: string,
  password?: string,
  ssl?: boolean | { rejectUnauthorized?: boolean },
}
```

**MySQL/MariaDB:**
```typescript
{
  host: string,
  port?: number,      // Default: 3306
  database: string,
  user: string,
  password: string,
  ssl?: boolean | object,
}
```

**SQLite:**
```typescript
{
  filename: string,   // Path or ':memory:'
  readonly?: boolean,
}
```

## Programmatic Usage

```typescript
import { getSourceManager, getSyncEngine, getVectorAdapter } from 'lokicms-plugin-sql';

// Access source manager
const sourceManager = getSourceManager();
const primary = sourceManager.getPrimary();

// Execute queries
const result = await primary.query('SELECT * FROM users WHERE status = $1', ['active']);

// Use sync engine
const syncEngine = getSyncEngine();
await syncEngine.sync('legacy');

// Vector search
const vectorAdapter = getVectorAdapter();
const results = await vectorAdapter.search(queryVector, {
  limit: 10,
  minSimilarity: 0.7,
});
```

## License

MIT
