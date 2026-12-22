"use client";

import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/layout/app-shell";
import { pillButton } from "@/components/formats/edit-row";
import { FormatHeader } from "@/components/formats/format-header";
import { FormatEditor } from "@/components/formats/format-editor";
import { AiDraftLabel } from "@/components/chat/chat-panel";
import { fetchTemplateDrafts } from "@/components/chat/template-drafts";
import { useSession } from "@/store/session-store";

export default function ReviewTemplateDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { roles } = useSession();
  const isAdmin = roles.includes("admin");
  const drafts = useQuery({ queryKey: ["chat-template-drafts"], queryFn: fetchTemplateDrafts, enabled: isAdmin });
  const proposal = drafts.data?.find((draft) => draft.id === id);
  return (
    <AppShell title="Revisar borrador del asistente" wide>
      <div className="mx-auto max-w-[1280px] min-[106.25rem]:max-w-[1432px]">
      {!isAdmin ? (
        <FormatHeader title="Borrador del asistente" lead="Solo el administrador puede crear formatos." />
      ) : drafts.isPending ? (
        <FormatHeader title="Borrador del asistente" lead={<p role="status">Cargando borrador…</p>} />
      ) : drafts.isError ? (
        <FormatHeader
          title="Borrador del asistente"
          lead={<p role="alert">No se pudo cargar el borrador.</p>}
          actions={
            <button type="button" className={pillButton} onClick={() => void drafts.refetch()}>
              Reintentar
            </button>
          }
        />
      ) : !proposal ? (
        <FormatHeader title="Borrador del asistente" lead={<p role="alert">Este borrador ya no está disponible o no pertenece a tu cuenta.</p>} />
      ) : (
        <FormatEditor key={proposal.id} mode="FORM" proposal={proposal} notice={<div className="mb-2"><AiDraftLabel /></div>} />
      )}
      </div>
    </AppShell>
  );
}
