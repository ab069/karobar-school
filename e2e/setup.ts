import type { Product } from "karobar-core/server";
import { serveForBrowser } from "karobar-core/testing";
import { z } from "zod";
import { product } from "../src/product.ts";

/** Also lets a test pretend it is another day, so that a month's fees can have been due for a while. */
const routes: Product["routes"] = (app, sql) => {
  product.routes?.(app, sql);
  app.post("/api/test-day", { config: { permission: "settings.write" } }, async (req) => {
    const { day } = z.object({ day: z.iso.date().nullable() }).parse(req.body);
    await sql.unsafe(`create or replace function school_today() returns date language sql stable as $$ select ${day ? `date '${day}'` : "(now() at time zone timezone)::date from settings"} $$`);
    return { ok: true };
  });
};

export default () => serveForBrowser({ ...product, routes }, { code: "owner", name: "Ayesha" }, 4370);
