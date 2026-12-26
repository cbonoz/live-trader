import { loadConfig } from "../config";
import { createDb } from "./client";

const cfg = loadConfig();
const handle = await createDb(cfg);
console.log(`[db] migrations applied to ${handle.kind} database`);
await handle.close();
