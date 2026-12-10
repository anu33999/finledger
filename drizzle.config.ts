import { defineConfig } from "drizzle-kit";

// `npm run db:migrate` applies ./drizzle to the PostgreSQL database in DATABASE_URL.
// Without DATABASE_URL the app uses embedded PGlite and migrates itself on start.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
