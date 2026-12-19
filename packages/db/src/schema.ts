import { generateId } from "@altsend/ids";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// An account is a customer workspace. Every query on customer data is scoped to one.
export const accounts = pgTable("accounts", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => generateId("acc")),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
