import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

document.addEventListener("contextmenu", (event) => {
  if (
    event.target instanceof Element &&
    event.target.closest('input, textarea, [contenteditable="true"], .selectable-text')
  ) {
    return;
  }
  event.preventDefault();
}, true);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
