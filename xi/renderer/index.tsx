import {
  StrictMode,
} from "react";

import {
  createRoot,
} from "react-dom/client";

const e = document.getElementById ("xi");

// The element is in index.html, next to this file, so a missing one means
// the two have gone out of step.
//
if (e === null)
  throw new Error ("index.html has no #xi element");

createRoot (e).render (
  <StrictMode>
    <main>Xi</main>
  </StrictMode>
);
