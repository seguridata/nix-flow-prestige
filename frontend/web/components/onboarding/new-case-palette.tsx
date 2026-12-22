"use client";

import { useMemo, useState } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ArrowLeft, CornerDownLeft, Search, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { ONBOARDING_KIND_TEXT as KIND_TEXT } from "@/components/onboarding/edit-onboarding-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tag } from "@/components/ui/pill-cta";
import { EASE_OUT } from "@/libs/motion";
import { initials, queueTag, splitFullName, type OnboardingCaseView } from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { buildOnboardingCreatePayload } from "@/services/payloads";

const fold = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Nueva alta como barra de comandos: primero se escribe a quién, Prestige sugiere a las personas que ya tienen
 * alta (para no duplicarlas) y, si es alguien nuevo, el formulario abre prellenado con su nombre.
 */
export function NewCasePalette({
  open,
  onOpenChange,
  existing,
  onPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  existing: OnboardingCaseView[];
  onPick: (row: OnboardingCaseView) => void;
}) {
  const [stage, setStage] = useState<"find" | "form">("find");
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [prefill, setPrefill] = useState("");
  const reduce = useReducedMotion();

  const matches = useMemo(() => {
    const needle = fold(query.trim());
    if (!needle) return existing.slice(0, 4);
    return existing.filter((r) => [r.fullName, r.email, r.username, r.curp, r.rfc].some((v) => v && fold(v).includes(needle))).slice(0, 5);
  }, [existing, query]);
  const options = [...matches.map((r) => ({ kind: "person" as const, row: r })), { kind: "new" as const }];
  const active = Math.min(cursor, options.length - 1);

  const reset = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setStage("find");
      setQuery("");
      setCursor(0);
    }
  };
  const choose = (i: number) => {
    const opt = options[i];
    if (!opt) return;
    if (opt.kind === "person") {
      onPick(opt.row);
      reset(false);
    } else {
      setPrefill(query);
      setStage("form");
    }
  };

  return (
    <Dialog open={open} onOpenChange={reset}>
      {stage === "find" ? (
        <DialogContent showClose={false} className="top-[18%] max-w-xl translate-y-0 gap-0 overflow-hidden rounded-[24px] p-0">
          <DialogTitle className="sr-only">Nueva alta</DialogTitle>
          <DialogDescription className="sr-only">Escribe el nombre de la persona. Si ya tiene alta, ábrela; si no, crea una nueva.</DialogDescription>
          <label className="flex items-center gap-3 border-b border-border px-5">
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="shrink-0 text-[15px] text-muted-foreground">Dar de alta a</span>
            <input
              autoFocus
              aria-label="Nombre, correo, CURP o RFC"
              className="h-16 min-w-0 flex-1 bg-transparent text-[17px] outline-none placeholder:text-muted-foreground/60"
              placeholder="nombre de la persona…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCursor(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCursor((c) => Math.min(options.length - 1, c + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor((c) => Math.max(0, c - 1));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  choose(active);
                }
              }}
            />
          </label>
          <ul role="listbox" aria-label="Sugerencias" className="max-h-[50dvh] overflow-y-auto p-2">
            {matches.length > 0 ? (
              <li role="presentation" className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">
                {query.trim() ? "Ya tienen alta" : "Recientes"}
              </li>
            ) : null}
            {options.map((opt, i) => {
              const tag = opt.kind === "person" ? queueTag(opt.row) : null;
              return (
                <motion.li
                  key={opt.kind === "person" ? opt.row.id : "new"}
                  role="option"
                  aria-selected={i === active}
                  initial={reduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.3,
                    ease: EASE_OUT,
                    delay: i * 0.03,
                  }}
                  onMouseEnter={() => setCursor(i)}
                  onClick={() => choose(i)}
                  className={cn(
                    "relative flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2",
                    opt.kind === "new" && matches.length > 0 && "mt-2",
                  )}
                >
                  {i === active ? (
                    <motion.span
                      layoutId="palette-active"
                      transition={{ duration: 0.25, ease: EASE_OUT }}
                      className="absolute inset-0 rounded-2xl bg-foreground/[0.05]"
                    />
                  ) : null}
                  {opt.kind === "person" ? (
                    <>
                      <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-foreground/[0.07] text-xs font-medium">
                        {initials(opt.row.fullName)}
                      </span>
                      <span className="relative min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{opt.row.fullName}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {KIND_TEXT[opt.row.kind] ?? opt.row.kind} · {opt.row.email}
                        </span>
                      </span>
                      {tag ? (
                        <Tag tone={tag.tone} className="relative">
                          {tag.label}
                        </Tag>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                        <UserPlus className="size-4" aria-hidden />
                      </span>
                      <span className="relative min-w-0 flex-1 text-[15px]">
                        {query.trim() ? (
                          <>
                            Nueva persona llamada <span className="font-medium">«{query.trim()}»</span>
                          </>
                        ) : (
                          "Nueva persona, llenar sus datos"
                        )}
                      </span>
                      {i === active ? <CornerDownLeft className="relative size-4 text-muted-foreground" aria-hidden /> : null}
                    </>
                  )}
                </motion.li>
              );
            })}
          </ul>
          <p className="flex items-center gap-4 border-t border-border px-5 py-3 text-xs text-muted-foreground">
            <span>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> para moverte
            </span>
            <span>
              <Kbd>Enter</Kbd> para elegir
            </span>
            <span>
              <Kbd>Esc</Kbd> para cerrar
            </span>
          </p>
        </DialogContent>
      ) : (
        <NewCaseForm key={prefill} prefill={prefill} onBack={() => setStage("find")} onDone={() => reset(false)} />
      )}
    </Dialog>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-sans text-[11px] font-medium text-foreground/70">{children}</kbd>;
}

function NewCaseForm({ prefill, onBack, onDone }: { prefill: string; onBack: () => void; onDone: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    kind: "EMPLEADO" as "EMPLEADO" | "PROVEEDOR" | "CLIENTE",
    ...splitFullName(prefill),
    email: "",
    curp: "",
    rfc: "",
  });
  // La casilla nunca viene marcada: el titular debe estar presente y aceptar por escrito.
  const [consent, setConsent] = useState(false);
  const notice = useQuery({
    queryKey: ["biometric-consent"],
    queryFn: () => apiClient.get<{ version: string; text: string }>("/onboarding/biometric-consent"),
  });
  const create = useMutation({
    mutationFn: () =>
      apiClient.post<OnboardingCaseView>(
        "/onboarding",
        buildOnboardingCreatePayload({
          ...form,
          fullName: [form.givenNames, form.lastName, form.secondLastName]
            .map((part) => part.trim())
            .filter(Boolean)
            .join(" "),
        }),
      ),
    onSuccess: (row) => {
      toast.success(
        row.username
          ? `Alta creada. Su usuario es ${row.username}. Continúa con la INE y la prueba de vida.`
          : "Alta creada. Continúa con la INE y la prueba de vida.",
      );
      queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      onDone();
      router.push(`/onboarding/${row.id}` as Route);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "No se pudo crear el alta"),
  });

  const ready = form.givenNames.trim().length >= 1 && form.lastName.trim().length >= 1 && /.+@.+\..+/.test(form.email) && consent && !!notice.data;

  return (
    <DialogContent
      className="max-h-[90dvh] max-w-lg overflow-y-auto rounded-[24px]"
      onInteractOutside={(e) => create.isPending && e.preventDefault()}
    >
      <DialogHeader>
        <button
          type="button"
          onClick={onBack}
          className="-ml-1 mb-1 inline-flex w-fit items-center gap-1.5 rounded-full px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> Buscar a otra persona
        </button>
        <DialogTitle>Nueva alta de identidad</DialogTitle>
        <DialogDescription>Datos de la persona y su consentimiento para tratar su INE y su biometría.</DialogDescription>
      </DialogHeader>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !create.isPending) create.mutate();
        }}
      >
        <Field label="Tipo de persona" htmlFor="alta-tipo">
          <Select id="alta-tipo" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}>
            {Object.entries(KIND_TEXT).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Nombre(s)" htmlFor="alta-nombre">
          <Input id="alta-nombre" value={form.givenNames} onChange={(e) => setForm({ ...form, givenNames: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Primer apellido" htmlFor="alta-apellido">
            <Input id="alta-apellido" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
          </Field>
          <Field label="Segundo apellido" htmlFor="alta-apellido2" optional>
            <Input id="alta-apellido2" value={form.secondLastName} onChange={(e) => setForm({ ...form, secondLastName: e.target.value })} />
          </Field>
        </div>
        <Field label="Correo" htmlFor="alta-correo">
          <Input
            id="alta-correo"
            type="email"
            autoFocus={Boolean(prefill.trim())}
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="CURP" htmlFor="alta-curp" optional>
            <Input id="alta-curp" value={form.curp} onChange={(e) => setForm({ ...form, curp: e.target.value })} />
          </Field>
          <Field label="RFC" htmlFor="alta-rfc" optional>
            <Input id="alta-rfc" value={form.rfc} onChange={(e) => setForm({ ...form, rfc: e.target.value })} />
          </Field>
        </div>

        <fieldset className="rounded-[14px] border border-border bg-muted/40 p-3">
          <legend className="px-1 text-sm font-medium">Consentimiento, versión {notice.data?.version ?? "…"}</legend>
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed">
            {notice.data?.text ?? "Cargando el texto del consentimiento…"}
          </p>
          <label className="mt-3 flex cursor-pointer items-start gap-3 text-sm leading-snug">
            <input
              type="checkbox"
              className="mt-0.5 size-6 shrink-0 accent-[var(--brand-carbon)]"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>El titular está presente y acepta por escrito el tratamiento de su biometría y de su INE.</span>
          </label>
        </fieldset>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={create.isPending} onClick={onDone}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!ready || create.isPending}>
            {create.isPending ? "Creando…" : "Iniciar alta"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
