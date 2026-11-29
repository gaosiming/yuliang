import React from "react";
import ReactDOM from "react-dom/client";
import PetApp from "./PetApp";
import { I18nProvider } from "../i18n";
import "../index.css";

ReactDOM.createRoot(document.getElementById("pet-root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <PetApp />
    </I18nProvider>
  </React.StrictMode>
);
