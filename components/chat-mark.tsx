import { CircleCheck, Hand, LoaderCircle, TriangleAlert } from "lucide-react";
import type { Mark } from "@/lib/live";
import { cn } from "@/lib/utils";

// How a chat is doing: always a shape and a word, never only a colour.
const MARKS: Record<Mark, { word: string; Icon: typeof Hand; look: string }> = {
  working: { word: "Working", Icon: LoaderCircle, look: "text-muted-foreground [&>svg]:motion-safe:animate-spin" },
  approval: { word: "Needs your OK", Icon: Hand, look: "font-medium text-amber-700 dark:text-amber-400" },
  finished: { word: "New answer", Icon: CircleCheck, look: "font-medium text-emerald-700 dark:text-emerald-400" },
  failed: { word: "Failed", Icon: TriangleAlert, look: "font-medium text-destructive" },
};

export function ChatMark({ mark }: { mark?: Mark }) {
  if (!mark) return null;
  const { word, Icon, look } = MARKS[mark];
  return <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs", look)}><Icon className="size-3.5" aria-hidden /> {word}</span>;
}
