import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
}

export function Button({ className, variant = "primary", ...props }: ButtonProps) {
  const base = "inline-flex items-center justify-center rounded-md px-3 py-2 text-sm font-medium transition";
  const variants = {
    primary: "bg-accent text-black hover:bg-accent2",
    secondary: "bg-panel2 text-text hover:bg-panel",
    ghost: "bg-transparent text-text hover:bg-panel",
    danger: "bg-danger text-black hover:opacity-90",
  };
  return <button className={cn(base, variants[variant], className)} {...props} />;
}
