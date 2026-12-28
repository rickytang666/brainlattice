import { Routes, Route, useLocation, useMatch } from "react-router-dom";
import { useState, useCallback } from "react";
import { Analytics } from "@vercel/analytics/react";
import ExampleGraph, { OldExampleRedirect } from "./components/dashboard/ExampleGraph";
import ProjectDashboard from "./components/dashboard/ProjectDashboard";
import LandingPage from "./components/dashboard/LandingPage";
import ConfigModal from "./components/dashboard/ConfigModal";
import CliAuthRoute from "./components/dashboard/CliAuthRoute";
import { useAuthSync } from "./hooks/useAuthSync";
import { Navbar } from "./components/layout/Navbar";
import { Footer } from "./components/layout/Footer";
import { shouldShowSpotlight } from "./config";
import { readLLMKey } from "./llmKey";
import { KeysSpotlight } from "./components/KeysSpotlight";

function hasSavedKey() {
  return readLLMKey() !== null;
}

function App() {
  useAuthSync();
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [hasKey, setHasKey] = useState(hasSavedKey);
  const [showSpotlight, setShowSpotlight] = useState(() => !hasSavedKey() && shouldShowSpotlight());
  const [crumbSlot, setCrumbSlot] = useState<HTMLDivElement | null>(null);
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null);
  const location = useLocation();
  const isLanding = location.pathname === "/";
  const isCliAuth = useMatch("/cli-auth") !== null;

  const refreshKey = useCallback(() => {
    setHasKey(hasSavedKey());
    setShowSpotlight(false);
  }, []);

  const handleClose = useCallback(() => setIsConfigOpen(false), []);

  return (
    <div
      className={`w-screen antialiased text-foreground bg-background flex flex-col ${isLanding ? "min-h-[100dvh]" : "h-[100dvh] overflow-hidden"}`}
    >
      <ConfigModal isOpen={isConfigOpen} onClose={handleClose} onConfigSaved={refreshKey} />
      {/* the CLI never uses the key saved here */}
      {showSpotlight && !isCliAuth && (
        <KeysSpotlight targetSelector="[data-spotlight='key-button']" onDismiss={() => setShowSpotlight(false)} />
      )}

      <Navbar
        onOpenConfig={() => setIsConfigOpen(true)}
        hasKey={hasKey}
        crumbSlotRef={setCrumbSlot}
        menuSlotRef={setMenuSlot}
      />

      <main className="flex-1 w-full relative">
        <Routes>
          <Route path="/examples/:exampleId" element={<ExampleGraph crumbSlot={crumbSlot} />} />
          <Route path="/scratchpad" element={<OldExampleRedirect />} />
          <Route path="/cli-auth" element={<CliAuthRoute />} />
          <Route path="/" element={<LandingPage />} />
          <Route path="/:projectId" element={<ProjectDashboard crumbSlot={crumbSlot} menuSlot={menuSlot} />} />
        </Routes>
      </main>

      {isLanding && <Footer />}
      <Analytics />
    </div>
  );
}

export default App;
