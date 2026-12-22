"use client";

import { use } from "react";
import { useQuery } from "@tanstack/react-query";

import { FormatHeader } from "@/components/formats/format-header";
import { FormatEditor } from "@/components/formats/format-editor";
import { AppShell } from "@/components/layout/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchFormat } from "@/services/formats-service";
import { useSession } from "@/store/session-store";

export default function EditarFormatoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { roles } = useSession();
  const isAdmin = roles.includes("admin");
  const format = useQuery({ queryKey: ["format", id, "edit"], queryFn: () => fetchFormat(id), enabled: isAdmin, retry: false, staleTime: 0 });

  return (
    <AppShell title={format.data?.name ?? "Editar formato"} wide>
      <div className="mx-auto max-w-[1280px] min-[106.25rem]:max-w-[1432px]">
      {!isAdmin ? (
        <FormatHeader title="Editar formato" lead="Solo el administrador puede editar formatos." />
      ) : format.isLoading ? (
        <>
          <FormatHeader title="Editar formato" lead="Abriendo el formato…" />
          <Skeleton className="h-[560px] rounded-[28px]" />
        </>
      ) : format.isError || !format.data ? (
        <FormatHeader title="Editar formato" lead={<p role="alert">No se encontró el formato.</p>} />
      ) : (
        <FormatEditor key={format.data.id} initial={format.data} />
      )}
      </div>
    </AppShell>
  );
}
