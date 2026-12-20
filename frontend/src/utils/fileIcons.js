import { File, FileCode2, FileJson, FileText, Image } from "lucide-react";

const BY_EXTENSION = {
  html: { icon: FileCode2, color: "text-orange-400" },
  htm: { icon: FileCode2, color: "text-orange-400" },
  css: { icon: FileCode2, color: "text-sky-400" },
  js: { icon: FileCode2, color: "text-yellow-300" },
  mjs: { icon: FileCode2, color: "text-yellow-300" },
  cjs: { icon: FileCode2, color: "text-yellow-300" },
  jsx: { icon: FileCode2, color: "text-cyan-300" },
  ts: { icon: FileCode2, color: "text-blue-400" },
  tsx: { icon: FileCode2, color: "text-blue-300" },
  json: { icon: FileJson, color: "text-amber-300" },
  md: { icon: FileText, color: "text-slate-300" },
  txt: { icon: FileText, color: "text-slate-400" },
  py: { icon: FileCode2, color: "text-emerald-400" },
  svg: { icon: Image, color: "text-pink-400" },
  png: { icon: Image, color: "text-pink-400" },
  jpg: { icon: Image, color: "text-pink-400" },
};

export function fileIcon(name = "") {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return BY_EXTENSION[ext] || { icon: File, color: "text-slate-400" };
}
