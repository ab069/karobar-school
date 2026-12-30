import { serve } from "karobar-core/server";
import { product } from "./product.ts";

await serve(product);
