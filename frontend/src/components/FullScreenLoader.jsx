import { Loader2 } from "lucide-react";
import Logo from "./Logo.jsx";

export default function FullScreenLoader({ label = "Loading…" }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-canvas">
      <Logo size="lg" />
      <div className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" />
        {label}
      </div>
    </div>
  );
}
