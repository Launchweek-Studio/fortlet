// What the Model library says while the teammate list turns @open off. The rest of the page is tested in smoke/model-library.spec.ts.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

const yaml = vi.hoisted(() => ({ change: null as null | ((text: string) => string) }));
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const readFileSync = (path: string, ...rest: []) => {
    const text = fs.readFileSync(path, ...rest);
    return yaml.change && String(path).endsWith("providers.yaml") ? yaml.change(String(text)) : text;
  };
  return { ...fs, readFileSync, default: { ...fs, readFileSync } };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const library = vi.hoisted(() => ({ inUse: "never shown" }));
vi.mock("@/components/model-library", () => ({ ModelLibrary: (props: { inUse: string }) => { library.inUse = props.inUse; return null; } }));

import ModelsPage from "@/app/models/page";
import { setSetting } from "@/lib/db/queries";

afterEach(() => { yaml.change = null; setSetting("open_place", "off"); });

test("the Model library says when @open is off although a model was picked, and then marks none as in use", () => {
  const shown = () => [renderToStaticMarkup(ModelsPage()).includes("@open is off"), library.inUse];
  setSetting("open_place", "mac"); setSetting("open_model_mac", "pretend:8b");
  expect(shown()).toEqual([false, "pretend:8b"]);
  yaml.change = (text) => text.replace(/(open:.*\n\s+enabled:) true/, "$1 false");
  expect(shown()).toEqual([true, ""]);
  yaml.change = () => "providers: [";
  expect(shown()).toEqual([true, ""]);
  yaml.change = null; setSetting("open_place", "off");
  expect(shown()).toEqual([false, ""]); // nobody picked one, so there is nothing to explain
});
