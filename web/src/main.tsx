import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import "./index.css";
import Studio from "./pages/Studio";
import Walk from "./pages/Walk";
import Ops from "./pages/Ops";
import ClientPage from "./pages/Client";
import Login from "./pages/Login";
import MyInspections from "./pages/MyInspections";
import { AuthProvider, RequireRole } from "./lib/auth";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<RequireRole roles={["admin"]}><Studio /></RequireRole>} />
        <Route path="/ops" element={<RequireRole roles={["ops", "admin"]}><Ops /></RequireRole>} />
        <Route path="/ops/:inspectionId" element={<RequireRole roles={["ops", "admin"]}><Ops /></RequireRole>} />
        <Route path="/jobs" element={<RequireRole roles={["worker"]}><MyInspections /></RequireRole>} />
        <Route path="/me" element={<RequireRole roles={["client"]}><MyInspections /></RequireRole>} />
        {/* Magic links — no login needed, scoped to one inspection by token. */}
        <Route path="/walk/:token" element={<Walk />} />
        <Route path="/client/:token" element={<ClientPage />} />
        <Route path="/unit/:token" element={<ClientPage />} />
        <Route
          path="*"
          element={
            <div className="grid h-dvh place-items-center bg-canvas px-6 text-center">
              <div>
                <p className="text-base font-semibold text-ink">This page doesn't exist</p>
                <p className="mt-1 text-sm text-ink-2">
                  Go to the <a href="/" className="font-medium text-ink underline">workspace</a> or the <a href="/ops" className="font-medium text-ink underline">inspection list</a>.
                </p>
              </div>
            </div>
          }
        />
      </Routes>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
