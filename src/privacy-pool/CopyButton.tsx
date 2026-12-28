import React from "react";
import { LuCopy } from "react-icons/lu";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = React.useState("");
  React.useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(""), 3000);
    return () => clearTimeout(timeout);
  }, [message]);
  return <button type="button" className="neurai-btn--secondary btn-sm" aria-live="polite" onClick={async () => {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied");
    } catch { setMessage("Copy manually"); }
  }}><LuCopy aria-hidden />{message || label}</button>;
}
