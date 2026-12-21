import { loader } from "@monaco-editor/react";

// Self-hosted Monaco. Left alone, @monaco-editor/react fetches the editor from cdn.jsdelivr.net on the
// first open (slow, and broken offline). Instead the bundled copy (utils/monacoBundle.js, a lazy chunk
// of its own) is handed to the loader before any <Editor> mounts. Only the IDE imports this module.

let monacoInstance = null;
let loading = null;

/** The bundled Monaco, once loaded; null before that. */
export const loadedMonaco = () => monacoInstance;

/**
 * Load the bundled Monaco and configure @monaco-editor/react to use it. Safe to call many times.
 * Every <Editor>/<DiffEditor> must wait for this: one that mounts first would fall back to the CDN.
 */
export function loadMonaco() {
  loading ??= import("./monacoBundle.js").then(
    ({ default: monaco }) => {
      loader.config({ monaco });
      monacoInstance = monaco;
      return monaco;
    },
    (err) => {
      loading = null; // a failed chunk download can be retried
      throw err;
    }
  );
  return loading;
}
