// The arrangement of the side by side page, without a browser.
import { describe, expect, test } from "vitest";
import { add, dividerOf, forget, GAP, leastSize, move, neighbour, panel, panelsOf, panelWith, place, putChat, READY_MADE, readLayout, rearrange, remove, resize, shapeOf, SMALLEST, swap, type Layout, type Panel } from "@/lib/layout";

const ready = (name: string) => READY_MADE.find((r) => r.name === name)!.make();
const fill = (l: Layout) => panelsOf(l).reduce((all, p, i) => putChat(all, p.id, "abcdefgh"[i]), l);
const chats = (l: Layout) => panelsOf(l).map((p) => p.chat).join("");
const of = (l: Layout, chat: string) => panelWith(l, chat)!.id;
const room = { w: 3000, h: 1400 };
const size = (l: Layout, chat: string) => { const { w, h } = place(l, room).panels.find((p) => p.panel.chat === chat)!; return [Math.round(w), Math.round(h)]; };

test("the ready-made arrangements fill the whole room without overlapping", () => {
  for (const { name, make } of READY_MADE) {
    const { panels, dividers } = place(make(), room);
    const area = [...panels, ...dividers].reduce((all, p) => all + p.w * p.h, 0);
    expect(Math.round(area), name).toBe(room.w * room.h);
    for (const a of panels) for (const b of panels) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, name).toBe(true);
  }
  expect(READY_MADE.map((r) => panelsOf(r.make()).length)).toEqual([2, 3, 4, 3]);
});

describe("moving panels around", () => {
  test("a panel can be put on any side of another, and closing it gives the room back", () => {
    const two = fill(ready("Two columns")), c: Panel = panel("c");
    expect(chats(add(two, of(two, "b"), "left", c))).toBe("acb");
    expect(chats(add(two, of(two, "b"), "right", c))).toBe("abc");
    const below = add(two, of(two, "b"), "down", c);
    expect([size(below, "a")[1], size(below, "c")[1]]).toEqual([1400, (1400 - GAP) / 2]);
    expect(remove(below, c.id)).toEqual(two);
    expect(remove(panel("a"), "nobody")).toMatchObject({ chat: "a" });
    const last = panel("a");
    expect(remove(last, last.id)).toBeNull();
  });

  test("moving or swapping keeps every chat, exactly once", () => {
    const grid = fill(ready("Two by two"));
    expect(chats(swap(grid, of(grid, "a"), of(grid, "d")))).toBe("dbca");
    const moved = move(grid, of(grid, "a"), of(grid, "d"), "right");
    expect(chats(moved).split("").sort().join("")).toBe("abcd");
    expect(neighbour(place(moved, room).panels, of(grid, "d"), "right")?.chat).toBe("a");
    expect(move(grid, of(grid, "a"), of(grid, "a"), "right")).toBe(grid); // dropped on itself
  });

  test("a deleted chat leaves an empty panel in its place", () => {
    const grid = fill(ready("Two by two"));
    expect(panelsOf(forget(grid, ["b"])).map((p) => p.chat)).toEqual(["a", null, "c", "d"]);
  });

  test("another arrangement takes over the open panels. With too few places, the active one stays and the rest are reported", () => {
    const grid = fill(ready("Two by two"));
    const { layout, closed } = rearrange(grid, ready("Two columns"), of(grid, "d"));
    expect([chats(layout), closed.map((p) => p.chat)]).toEqual(["ad", ["b", "c"]]);
    expect(of(layout, "d")).toBe(of(grid, "d")); // the same panel, so its chat is not loaded again
    const more = rearrange(fill(ready("Two columns")), ready("Three columns"), "x");
    expect(panelsOf(more.layout).map((p) => p.chat)).toEqual(["a", "b", null]);
    const halfEmpty = putChat(grid, of(grid, "a"), null); // an empty panel goes before a chat does
    expect(chats(rearrange(halfEmpty, ready("Three columns"), of(grid, "d")).layout)).toBe("bcd");
    const draft = of(grid, "a"), kept = rearrange(halfEmpty, ready("Two columns"), of(grid, "d"), (p) => p.id === draft); // unless something unsent is in it
    expect([panelsOf(kept.layout).map((p) => p.id), kept.closed.map((p) => p.chat)]).toEqual([[draft, of(grid, "d")], ["b", "c"]]);
  });
});

describe("sizes", () => {
  test("a divider stops at the smallest size, and only its two neighbours change", () => {
    const three = fill(ready("Three columns")), [first] = place(three, room).dividers;
    const wide = resize(three, first, 5000);
    expect([size(wide, "b")[0], size(wide, "c")[0]]).toEqual([SMALLEST.w, size(three, "c")[0]]);
    expect(size(resize(three, first, -5000), "a")[0]).toBe(SMALLEST.w);
    expect(size(resize(three, first, 100), "a")[0]).toBe(size(three, "a")[0] + 100);
  });

  test("a divider moves only its two neighbours, also when another panel is held at its smallest size", () => {
    const three = { ...ready("Three columns"), sizes: [0.2, 0.4, 0.4] } as Layout, narrow = { w: 1200, h: 800 };
    const widths = (l: Layout) => place(l, narrow).panels.map((p) => Math.round(p.w));
    expect(widths(three)).toEqual([340, 422, 422]);
    expect(widths(resize(three, place(three, narrow).dividers[0], 40))).toEqual([380, 382, 422]);
    const big = ready("One big, two small"), [d] = place(big, { w: 375, h: 800 }).dividers;
    expect(resize(big, d, 60)).toEqual(big); // no room to move: the proportions for a larger window stay
  });

  test("in a small window nothing gets smaller than the smallest size: the page gets larger instead", () => {
    let many: Layout = fill(ready("Three columns"));
    for (let i = 0; i < 9; i++) many = add(many, panelsOf(many)[0].id, "right", panel());
    for (const w of [300, 1000, 4000, 9000]) {
      const p = place(many, { w, h: 200 });
      expect(p.w).toBe(Math.max(w, leastSize(many).w));
      for (const { w: pw, h: ph } of p.panels) { expect(pw).toBeGreaterThanOrEqual(SMALLEST.w - 0.1); expect(ph).toBeGreaterThanOrEqual(SMALLEST.h - 0.1); }
    }
  });

  test("wider and taller find the nearest divider, and know which way it goes", () => {
    const big = fill(ready("One big, two small"));
    const wider = (chat: string, dir: "row" | "column") => {
      const found = dividerOf(big, of(big, chat), dir);
      const d = found && place(big, room).dividers.find((x) => x.split === found.split && x.index === found.index);
      return d ? size(resize(big, d, found.sign * 50), chat)[dir === "row" ? 0 : 1] - size(big, chat)[dir === "row" ? 0 : 1] : null;
    };
    expect([wider("a", "row"), wider("b", "row"), wider("c", "column"), wider("a", "column")]).toEqual([50, 50, 50, null]);
  });
});

test("the panel next to this one", () => {
  const { panels } = place(fill(ready("One big, two small")), room), next = (chat: string, side: "left" | "right" | "up" | "down") => neighbour(panels, panels.find((p) => p.panel.chat === chat)!.panel.id, side)?.chat;
  expect([next("a", "right"), next("c", "left"), next("b", "down"), next("c", "up"), next("a", "left"), next("a", "down")]).toEqual(["b", "a", "c", "b", undefined, undefined]);
});

test("the neighbour is the one that lines up best, whatever the rounding", () => {
  const row = (dir: "row" | "column", sizes: number[], children: Layout[]): Layout => ({ kind: "split", id: crypto.randomUUID(), dir, sizes, children });
  const l = row("row", [0.5, 0.5], [row("column", [0.3, 0.7], [row("row", [0.45, 0.55], [panel("a"), panel("b")]), panel("big")]), panel("d")]);
  for (let w = 1450; w < 3400; w++) expect(neighbour(place(l, { w, h: 1300 }).panels, of(l, "d"), "left")?.chat).toBe("big");
});

test("a saved arrangement holds no chats and can be used twice, and nonsense in the browser's storage is ignored", () => {
  const grid = fill(ready("One big, two small")), [one, two] = [shapeOf(grid), shapeOf(grid)];
  expect(panelsOf(one).every((p) => p.chat === null)).toBe(true);
  expect(panelsOf(one).some((p) => panelsOf(two).some((q) => q.id === p.id))).toBe(false);
  expect(place(one, room).panels.map((p) => p.w)).toEqual(place(grid, room).panels.map((p) => p.w));
  expect(readLayout(JSON.parse(JSON.stringify(grid)))).toEqual(grid);
  const double = putChat(grid, of(grid, "b"), "a");
  for (const bad of [null, 5, {}, { ...grid, sizes: [1] }, { ...grid, sizes: [5, 5] }, { ...grid, children: [] }, double]) expect(readLayout(bad)).toBeNull();
});
