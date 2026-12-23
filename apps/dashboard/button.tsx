import { Slot } from "@radix-ui/react-slot";
import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import { twMerge } from "tailwind-merge";
const variants = cva(
  "inline-flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition disabled:opacity-50",
  {
    variants: {
      variant: { default: "primary", outline: "outlineBtn", ghost: "ghost" },
    },
  },
);
export function Button({
  variant = "default",
  asChild,
  className,
  ...props
}: ComponentProps<"button"> & {
  variant?: "default" | "outline" | "ghost";
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp className={twMerge(variants({ variant }), className)} {...props} />
  );
}
