import * as React from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/libs/utils";

/** Select nativo (accesible y cómodo en móvil) con la misma altura y foco que `Input`. */
function Select({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <div className="relative">
      <select
        data-slot="select"
        className={cn(
          "h-12 w-full cursor-pointer appearance-none truncate pl-4 pr-10 text-base sm:text-[15px] rounded-[14px] bg-background text-foreground shadow-[inset_0_0_0_1px_#858d87] outline-none transition-[box-shadow,background-color] duration-200 hover:shadow-[inset_0_0_0_1px_var(--foreground)] focus-visible:shadow-[inset_0_0_0_2px_var(--brand-green-ink)] disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:shadow-[inset_0_0_0_2px_var(--destructive)]",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

export { Select };
