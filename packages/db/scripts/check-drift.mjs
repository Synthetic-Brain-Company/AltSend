// Fails when src/schema.ts has a change that no migration covers.
// It asks drizzle-kit to generate a migration. If any file appears, the schema has drifted.
// It then removes what it made, so the working tree stays as it was.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const migrations = join(root, "migrations");
const journalPath = join(migrations, "meta", "_journal.json");

const list = () => [...readdirSync(migrations), ...readdirSync(join(migrations, "meta"))];

const before = new Set(list());
const journalBefore = existsSync(journalPath) ? readFileSync(journalPath, "utf8") : null;

const result = spawnSync(
  process.execPath,
  [join(root, "node_modules", "drizzle-kit", "bin.cjs"), "generate"],
  { cwd: root, encoding: "utf8" },
);

const created = [];
for (const file of readdirSync(migrations)) {
  if (!before.has(file) && file !== "meta") created.push(join(migrations, file));
}
for (const file of readdirSync(join(migrations, "meta"))) {
  if (!before.has(file)) created.push(join(migrations, "meta", file));
}

// Put everything back before we report.
for (const file of created) rmSync(file, { force: true });
if (journalBefore !== null) writeFileSync(journalPath, journalBefore);

if (result.status !== 0) {
  process.stderr.write(`drizzle-kit generate failed:\n${result.stdout}${result.stderr}\n`);
  process.exit(1);
}
if (created.length > 0) {
  process.stderr.write(
    "Schema drift: src/schema.ts has changes with no migration. Run `pnpm db:generate`, read the SQL, and commit it.\n",
  );
  process.exit(1);
}
process.stdout.write("No schema drift: the migrations match src/schema.ts.\n");
