import * as React from "react";

import { cn } from "@/libs/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex h-12 w-full min-w-0 px-4 text-base placeholder:text-muted-foreground sm:text-[15px] rounded-[14px] bg-background text-foreground shadow-[inset_0_0_0_1px_#858d87] outline-none transition-[box-shadow,background-color] duration-200 hover:shadow-[inset_0_0_0_1px_var(--foreground)] focus-visible:shadow-[inset_0_0_0_2px_var(--brand-green-ink)] disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:shadow-[inset_0_0_0_2px_var(--destructive)]",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
