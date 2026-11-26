import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import * as schema from './schema.ts'

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url))

/** Connects and applies the pending migrations. */
export async function connect(url: string) {
  const db = drizzle(postgres(url, { onnotice: () => {} }), { schema })
  await migrate(db, { migrationsFolder: MIGRATIONS })
  return db
}

export type Db = Awaited<ReturnType<typeof connect>>
