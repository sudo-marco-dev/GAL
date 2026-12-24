import React from "react";
import ReactDOM from "react-dom/client";
import { AuthProvider } from "./context/AuthContext";
import { App } from "./App";
import { registerServiceWorker } from "./lib/pwa";
import "./index.css";

registerServiceWorker({
  onUpdateReady: (applyUpdate) => {
    window.dispatchEvent(
      new CustomEvent("prism:sw-update", { detail: { applyUpdate } }),
    );
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </React.StrictMode>,
);
