/**
 * @dashlamp/server: the DashLamp API as a framework-agnostic Fetch handler.
 *
 *   import { createApi, createPgPoolDb, createAmplifyAuth } from '@dashlamp/server'
 *
 * Database drivers that pull in heavy dependencies live on their own entry points so a hosted
 * build never bundles them: '@dashlamp/server/pglite' (embedded PostgreSQL for dev and tests) and
 * '@dashlamp/server/migrate' (the dev migration runner, which reads files from disk).
 */
export { createApi, type Api, type ApiDeps, type HandleOptions } from './api.js';
export type { Logger, PushConfig, ServerConfig, RateLimitName } from './context.js';
export type { AuthProvider, SessionUser } from './auth/types.js';
export { createDevAuth, DEV_SESSION_COOKIE, DEV_SESSION_HEADER, type DevAuth, type DevAuthOptions } from './auth/dev.js';
export { createAmplifyAuth, type AmplifyAuthOptions, type AmplifyServerAuthLike } from './auth/amplify.js';
export type { Db, Queryable, QueryResult } from './db/types.js';
export { createPgPoolDb, type PgPoolLike, type PgClientLike } from './db/pg-pool.js';
export { MCP_PROTOCOL_VERSIONS, MCP_TOOLS } from './routes/mcp.js';
export type * from './api-types.js';
