import { defineConfig } from 'drizzle-kit'

// Generate a migration after a schema change: pnpm --filter @poa/api db:generate
export default defineConfig({ dialect: 'postgresql', schema: './src/db/schema.ts', out: './drizzle' })
