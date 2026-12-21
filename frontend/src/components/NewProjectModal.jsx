import { useId, useRef, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { Loader2, X } from "lucide-react";
import { errorMessage } from "../utils/axios.js";
import { useDialog } from "../hooks/useDialog.js";

const NAME_MAX = 80;
const DESCRIPTION_MAX = 300;

export default function NewProjectModal({ open, onClose, onCreate }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef(null);
  const titleId = useId();

  function close() {
    if (saving) return;
    setName("");
    setDescription("");
    setError("");
    onClose();
  }

  // Escape closes, Tab stays inside, and focus returns to "New project" afterwards.
  useDialog(dialogRef, open, close);

  async function submit(e) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Give your project a name");
    if (/[/\\]/.test(trimmed)) return setError("The name can't contain / or \\");
    setSaving(true);
    setError("");
    try {
      await onCreate({ name: trimmed, description: description.trim() });
      setName("");
      setDescription("");
    } catch (err) {
      setError(errorMessage(err, "Could not create the project"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <m.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={close}
        >
          <m.form
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onSubmit={submit}
            onMouseDown={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl outline-none"
          >
            <div className="flex items-center justify-between">
              <h2 id={titleId} className="text-lg font-semibold">
                New project
              </h2>
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <label className="mt-5 block text-sm text-slate-300">
              Name
              <input
                data-autofocus
                value={name}
                maxLength={NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Digital Clock"
                className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm outline-none transition focus:border-accent"
              />
            </label>
            <label className="mt-4 block text-sm text-slate-300">
              Description <span className="text-muted">(optional)</span>
              <textarea
                value={description}
                maxLength={DESCRIPTION_MAX}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="What are you building?"
                className="mt-1.5 w-full resize-none rounded-lg border border-line bg-canvas px-3 py-2 text-sm outline-none transition focus:border-accent"
              />
            </label>

            {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={close} className="rounded-lg px-4 py-2 text-sm text-muted hover:bg-panel-2 hover:text-white">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="bg-brand flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Create project
              </button>
            </div>
          </m.form>
        </m.div>
      )}
    </AnimatePresence>
  );
}
