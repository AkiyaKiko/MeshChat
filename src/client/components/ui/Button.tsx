import type { ComponentProps } from "react";

const variants = { primary: "btn-primary", secondary: "btn-secondary", lime: "btn-lime", ghost: "btn-ghost", danger: "btn-danger" };
const sizes = { normal: "", small: "btn-small", icon: "btn-icon" };

type ButtonProps = ComponentProps<"button"> & {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
};

export function Button({ variant = "primary", size = "normal", className, ...props }: ButtonProps) {
  const classes = ["button inline-flex items-center justify-center gap-2", variants[variant], sizes[size], className];
  return <button className={classes.filter(Boolean).join(" ")} {...props} />;
}
