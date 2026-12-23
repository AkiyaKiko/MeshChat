import { Button as KomponentsButton, type ButtonProps as KomponentsButtonProps } from "../komponents/button";

const variants = { primary: "primary", secondary: "outline", ghost: "ghost", danger: "destructive" } as const;
const sizes = { normal: "md", small: "sm", icon: "icon" } as const;
const layoutClass = { normal: "", small: "btn-small", icon: "btn-icon" };

type ButtonProps = Omit<KomponentsButtonProps, "variant" | "size"> & {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
};

export function Button({ variant = "primary", size = "normal", type = "submit", className,
  hoverEffect = variant === "primary" && size === "normal" ? "lift" : "none", clickEffect = "press", ...props }: ButtonProps) {
  return <KomponentsButton {...props} type={type} variant={variants[variant]} size={sizes[size]} hoverEffect={hoverEffect} clickEffect={clickEffect}
    className={["button", layoutClass[size], className].filter(Boolean).join(" ")} />;
}
