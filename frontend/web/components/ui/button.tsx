import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/libs/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium transition-[color,background-color,border-color,box-shadow,filter,transform] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.985] disabled:pointer-events-none disabled:opacity-40 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-4",
  {
    variants: {
      variant: {
        default: "bg-foreground text-background hover:bg-[#2b2b2b]",
        // Sobre fondo carbón, donde la píldora carbón no se distinguiría.
        brand: "bg-primary text-primary-foreground hover:brightness-[0.96]",
        secondary:
          "bg-secondary text-secondary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.08),0_1px_2px_rgb(25_25_25/0.2)] hover:bg-brand-carbon-soft",
        outline:
          "bg-background text-foreground shadow-[inset_0_0_0_1px_#b9beb9] hover:shadow-[inset_0_0_0_1px_var(--foreground)]",
        ghost: "text-foreground hover:bg-foreground/[0.06]",
        link: "text-foreground underline underline-offset-4 decoration-border hover:decoration-foreground p-0 h-auto",
        destructive:
          "bg-destructive text-destructive-foreground hover:brightness-95",
      },
      size: {
        default: "h-11 px-5",
        sm: "h-9 px-3.5 text-sm",
        lg: "h-12 px-7 text-base",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
