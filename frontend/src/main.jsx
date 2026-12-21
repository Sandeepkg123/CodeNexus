import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { LazyMotion, MotionConfig } from "motion/react";

import App from "./App.jsx";
import { store } from "./redux/store.js";
import { loadMotionFeatures } from "./routes.js";
import "./index.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Provider store={store}>
      <BrowserRouter>
        {/* `m.*` components get their animation code from a separate chunk, so it isn't in the
            main bundle. Not `strict`: the IDE's components still use the self-contained `motion.*`.
            reducedMotion="user" honours the OS "reduce motion" setting. */}
        <MotionConfig reducedMotion="user">
          <LazyMotion features={loadMotionFeatures}>
            <App />
          </LazyMotion>
        </MotionConfig>
        <Toaster
          position="top-right"
          toastOptions={{
            style: { background: "#161d33", color: "#e2e8f0", border: "1px solid #232b45" },
          }}
        />
      </BrowserRouter>
    </Provider>
  </StrictMode>
);
