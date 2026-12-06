"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MULTILATERAL_WARNING } from "@/libs/multilateral-methods";

/** Aviso al elegir la firma multilateral (todo o nada). Cerrarlo sin aceptar equivale a cancelar. */
export function MultilateralWarningDialog({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title={MULTILATERAL_WARNING.title}
      description={MULTILATERAL_WARNING.body}
      confirmLabel={MULTILATERAL_WARNING.confirm}
      cancelLabel={MULTILATERAL_WARNING.cancel}
      onConfirm={onConfirm}
    />
  );
}
