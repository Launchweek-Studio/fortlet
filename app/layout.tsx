import { Geist } from "next/font/google";
import "./globals.css";
import { Sidebar } from "@/components/sidebar";
import { Toaster } from "@/components/toaster";
import { listConversations } from "@/lib/db/queries";
import { cn } from "@/lib/utils";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

// Everything comes from the local database at request time. Nothing is prebuilt.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: LayoutProps<"/">) {
  const conversations = listConversations().map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  return (
    // Dark by default. The tiny script applies a saved light-mode choice before the first paint.
    <html lang="en" className={cn("dark h-full font-sans antialiased", geist.variable)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: "if(localStorage.theme==='light')document.documentElement.classList.remove('dark')" }} />
      </head>
      <body className="h-full">
        <div className="flex h-full">
          <Sidebar conversations={conversations} />
          <main className="h-full min-w-0 flex-1">{children}</main>
        </div>
        <Toaster />
      </body>
    </html>
  );
}
