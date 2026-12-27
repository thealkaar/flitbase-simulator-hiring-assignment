import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { startFlagsPolling } from './store/flags.store';
import { IncidentGate } from './pages/IncidentGate';
import { JoinPage } from './pages/JoinPage';
import { LandingPage } from './pages/LandingPage';

export function App() {
  useEffect(() => startFlagsPolling(1500), []);
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/join" element={<JoinPage />} />
        <Route path="/incident" element={<IncidentGate />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
