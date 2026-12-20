import { join } from "node:path";

// Everything the app saves (database, images, uploads, logs) lives in one folder: "data" in the project.
// Tests point FORTLET_DATA_DIR at a throwaway folder so they never touch the real one.
// (The turbopackIgnore notes tell the build not to try to bundle whatever folder this points at.)
export const dataDir = (...parts: string[]) =>
  join(/*turbopackIgnore: true*/ process.env.FORTLET_DATA_DIR || join(/*turbopackIgnore: true*/ process.cwd(), "data"), ...parts);
