import { ProvidersPanel } from "@/components/providers-panel";
import { providerStatus } from "@/lib/providers/status";

export default async function ProvidersPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 pl-14 md:pl-4">
        <h1 className="text-2xl font-semibold">Providers</h1>
        <ProvidersPanel initial={await providerStatus()} />
      </div>
    </div>
  );
}
