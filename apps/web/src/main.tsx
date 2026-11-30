// Entry point: mount the React app into <div id="root"> in index.html
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("index.html is missing <div id=\"root\">");

createRoot(rootElement).render(
  // StrictMode runs extra checks in development to surface bugs early
  <StrictMode>
    <App />
  </StrictMode>,
);
