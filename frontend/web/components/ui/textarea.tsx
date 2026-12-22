import * as React from "react";

import { cn } from "@/libs/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "min-h-[104px] w-full resize-y px-4 py-3 text-base leading-snug placeholder:text-muted-foreground sm:text-[15px] rounded-[14px] bg-background text-foreground shadow-[inset_0_0_0_1px_#858d87] outline-none transition-[box-shadow,background-color] duration-200 hover:shadow-[inset_0_0_0_1px_var(--foreground)] focus-visible:shadow-[inset_0_0_0_2px_var(--brand-green-ink)] disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:shadow-[inset_0_0_0_2px_var(--destructive)]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
