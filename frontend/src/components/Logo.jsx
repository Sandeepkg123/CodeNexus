export default function Logo({ size = "md", showText = true }) {
  const box = size === "lg" ? "h-12 w-12 rounded-2xl text-2xl" : size === "sm" ? "h-7 w-7 rounded-lg text-sm" : "h-9 w-9 rounded-xl text-lg";
  const text = size === "lg" ? "text-3xl" : size === "sm" ? "text-base" : "text-xl";
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className={`bg-brand grid place-items-center font-black text-white shadow-lg shadow-violet-500/20 ${box}`}>C</div>
      {showText && (
        <span className={`font-semibold tracking-tight ${text}`}>
          Code<span className="text-brand">Nexus</span>
        </span>
      )}
    </div>
  );
}
