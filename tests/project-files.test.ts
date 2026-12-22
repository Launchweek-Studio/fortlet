// When the chat offers "Bring it back" after an undo.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { StepsAfter } from "@/components/project-files";
import type { StepView } from "@/lib/undo";

const step = (kind: StepView["kind"], messageId: string, fileCount: number): StepView => ({ id: `${kind} ${messageId}`, messageId, kind, files: [], fileCount, notCovered: [], createdAt: 1, canUndo: true, unfinished: false });
const drawn = (steps: StepView[], question: string) => renderToStaticMarkup(createElement(StepsAfter, { steps, question, disabled: false }));

test.each([
  ["right after the undo", [], true],
  ["after an answer that changed no file", [step("answer", "2", 0)], true],
  ["after an answer that changed a file", [step("answer", "2", 1)], false],
])("Bring it back: %s", (_when, later, offered) => {
  const steps = [step("answer", "1", 2), step("undo", "1", 2), ...later];
  expect(drawn(steps, "1").includes("Bring it back")).toBe(offered);
});

test("after two undos in a row, they can be brought back one by one", () => {
  const steps = [step("answer", "1", 1), step("answer", "2", 1), step("undo", "2", 3), step("undo", "1", 5)]; // told apart by their number of files
  const offered = () => [...drawn(steps, "2").matchAll(/You put (\d) files back(?:(?!You ).)*Bring it back/g)].map((m) => m[1]);
  expect(offered()).toEqual(["5"]);
  steps.push(step("back", "1", 5));
  expect(offered()).toEqual(["3"]);
  steps.push(step("back", "2", 3));
  expect(offered()).toEqual([]);
});
