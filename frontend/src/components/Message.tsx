import type { ReactNode } from "react";
import { IconLoader2 } from "@tabler/icons-react";

interface ErrorMessageProps {
  children: ReactNode;
  action?: string;
  onAction?: () => void;
  className?: string;
}

export function ErrorMessage({ children, action, onAction, className = "" }: ErrorMessageProps) {
  return (
    <p className={`text-[14px] leading-[21px] text-destructive ${className}`}>
      {/* the button stays outside, or a change of its label makes a screen reader read the line again */}
      <span role="alert">{children}</span>
      {action && (
        <>
          {" "}
          <button onClick={onAction} className="font-medium text-foreground underline underline-offset-[3px]">
            {action}
          </button>
        </>
      )}
    </p>
  );
}

export function LoadingMessage({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <p
      role="status"
      className={`flex items-center gap-2 text-[14px] leading-[21px] text-muted-foreground ${className}`}
    >
      <IconLoader2 className="h-4 w-4 shrink-0 animate-spin" stroke={1.75} />
      {children}
    </p>
  );
}
