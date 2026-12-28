import { Geist } from "next/font/google";
import "./globals.css";
import { ProjectsOnPage } from "@/components/projects";
import { Sidebar } from "@/components/sidebar";
import { Toaster } from "@/components/toaster";
import { helperChatIds, listConversations } from "@/lib/db/queries";
import { listProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

// Everything comes from the local database at request time. Nothing is prebuilt.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: LayoutProps<"/">) {
  const helpers = new Set(helperChatIds());
  const conversations = listConversations().map(({ id, title, updatedAt, projectId }) => ({ id, title, updatedAt, projectId, helper: helpers.has(id) }));
  const projects = listProjects().map(({ id, name, folder, freedom, sitesJson, undoBytes, mainChatId }) => ({ id, name, folder, freedom, sites: JSON.parse(sitesJson) as string[], undoBytes, mainChatId }));
  return (
    // Dark by default. The tiny script applies a saved light-mode choice before the first paint.
    <html lang="en" className={cn("dark h-full font-sans antialiased", geist.variable)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: "if(localStorage.theme==='light')document.documentElement.classList.remove('dark')" }} />
      </head>
      <body className="h-full">
        <ProjectsOnPage projects={projects} chats={Object.fromEntries(conversations.flatMap((c) => (c.projectId ? [[c.id, c.projectId]] : [])))}>
          <div className="flex h-full">
            <Sidebar conversations={conversations} projects={projects} />
            <main className="h-full min-w-0 flex-1">{children}</main>
          </div>
        </ProjectsOnPage>
        <Toaster />
      </body>
    </html>
  );
}
