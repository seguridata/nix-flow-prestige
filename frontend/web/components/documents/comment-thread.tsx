"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import { motion } from "motion/react";
import { toast } from "sonner";

import { PersonDot, control } from "@/components/new/ficha";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { buildCommentPayload } from "@/services/payloads";

interface Comment {
  id: string;
  authorName: string;
  body: string;
  createdAt: string;
}

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Comentarios del expediente. La misma consulta sirve para contarlos en la barra. */
export function useComments(documentId: string) {
  return useQuery({
    queryKey: ["comments", documentId],
    queryFn: () => apiClient.get<Comment[]>(`/documents/${documentId}/comments`),
  });
}

export function CommentThread({ documentId }: { documentId: string }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const comments = useComments(documentId);
  const add = useMutation({
    mutationFn: () => apiClient.post(`/documents/${documentId}/comments`, buildCommentPayload(body)),
    onSuccess: () => {
      setBody("");
      queryClient.invalidateQueries({ queryKey: ["comments", documentId] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "No se pudo publicar el comentario."),
  });
  const items = comments.data ?? [];
  const authors = [...new Set(items.map((c) => c.authorName))];

  return (
    <div>
      {comments.isError ? (
        <p role="alert" className="text-[15px] text-muted-foreground">
          No pudimos cargar los comentarios.{" "}
          <button type="button" className="font-semibold text-foreground underline underline-offset-4" onClick={() => comments.refetch()}>
            Reintentar
          </button>
        </p>
      ) : items.length === 0 ? (
        <p className="text-[15px] text-muted-foreground">{comments.isLoading ? "Cargando comentarios…" : "Nadie ha comentado. Lo que escribas lo verán quienes participan en el expediente."}</p>
      ) : (
        <ul className="max-h-[46vh] space-y-5 overflow-y-auto pr-1">
          {items.map((c, i) => (
            <motion.li key={c.id} className="flex gap-3" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, delay: Math.min(i, 6) * 0.05, ease: EASE_OUT }}>
              <PersonDot index={authors.indexOf(c.authorName)} name={c.authorName} />
              <div className="min-w-0">
                <p className="text-[15px]">
                  <span className="font-semibold">{c.authorName}</span> <span className="whitespace-nowrap text-[13px] text-muted-foreground">{when.format(new Date(c.createdAt))}</span>
                </p>
                <p className="mt-0.5 break-words text-[15px] leading-relaxed">{c.body}</p>
              </div>
            </motion.li>
          ))}
        </ul>
      )}
      <form
        className={cn(control, "mt-6 pl-4 pr-1.5 focus-within:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]")}
        onSubmit={(e) => {
          e.preventDefault();
          if (body.trim() && !add.isPending) add.mutate();
        }}
      >
        <input
          aria-label="Escribe un comentario"
          placeholder="Escribe un comentario"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
        <button
          type="submit"
          aria-label="Publicar comentario"
          disabled={!body.trim() || add.isPending}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-foreground text-background outline-none transition-[opacity,transform] duration-200 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 active:scale-95 disabled:opacity-30"
        >
          <ArrowUp className="size-[18px]" strokeWidth={2} aria-hidden />
        </button>
      </form>
    </div>
  );
}
