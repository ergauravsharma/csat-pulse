// Settings for drizzle-kit, the tool that turns src/db/schema.ts into SQL migrations.
// Run: npm run db:generate -w apps/api   (after changing the schema)
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle", // generated .sql files: commit them
});
