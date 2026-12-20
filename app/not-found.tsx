import Link from "next/link";

// Without a <title> of its own, so the one with the number of chats that need the user stays.
export default function NotFound() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
      <h1 className="text-2xl font-semibold">This page does not exist</h1>
      <p className="text-muted-foreground">If it was a chat, it has been deleted.</p>
      <Link href="/" className="underline underline-offset-2">Start a new chat</Link>
    </div>
  );
}
