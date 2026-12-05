import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import "./index.css";
import Studio from "./pages/Studio";
import Walk from "./pages/Walk";
import Ops from "./pages/Ops";
import UnitPage from "./pages/Unit";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Studio />} />
        <Route path="/walk/:token" element={<Walk />} />
        <Route path="/ops" element={<Ops />} />
        <Route path="/unit/:token" element={<UnitPage />} />
        <Route path="*" element={<div className="grid h-dvh place-items-center font-mono text-sm text-slate-500">Not found — try / , /ops</div>} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
