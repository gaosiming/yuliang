import React from "react";
import ReactDOM from "react-dom/client";
import { PetDebugStudio } from "../components/PetDebugStudio";
import "../index.css";

const params = new URLSearchParams(window.location.search);
const initialTab = params.get("tab") === "broadcast" ? "broadcast" : "motion";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <PetDebugStudio standalone initialTab={initialTab} />
  </React.StrictMode>
);
