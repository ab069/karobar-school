import { createOwnerFromTerminal } from "karobar-core/server";
import { product } from "./product.ts";

await createOwnerFromTerminal(product);
