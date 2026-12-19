import { useEffect } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Compass, Layers } from 'lucide-react';
import { AuthProvider } from './lib/auth';
import { ToastProvider, Button } from './components/ui';
import StaffLayout from './components/StaffLayout';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Portal from './pages/Portal';
import Operations from './pages/Operations';
import Candidates from './pages/Candidates';
import Payments from './pages/Payments';
import Allocation from './pages/Allocation';
import AdmitCards from './pages/AdmitCards';
import Scoring from './pages/Scoring';
import Objections from './pages/Objections';
import Results from './pages/Results';
import Notifications from './pages/Notifications';
import Departments from './pages/Departments';
import EventLog from './pages/EventLog';
import Engineering from './pages/Engineering';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

function NotFound() {
  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center px-5">
      <div className="max-w-md text-center">
        <div className="mx-auto size-14 rounded-2xl bg-accent text-accent-foreground flex items-center justify-center">
          <Compass className="size-7" />
        </div>
        <div className="font-mono text-xs tracking-widest uppercase text-muted-foreground mt-6">404 · page not found</div>
        <h1 className="font-semibold text-3xl tracking-tight mt-2">This page is not on the ledger.</h1>
        <p className="text-sm text-muted-foreground mt-3 leading-relaxed">
          The link may be mistyped, or the page may have moved. From here you can head back to the board home page, sign in as staff, or check a candidate application.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Link to="/">
            <Button className="rounded-xl">
              <Layers className="size-4" /> Board home
            </Button>
          </Link>
          <Link to="/login">
            <Button variant="outline" className="rounded-xl">
              Staff sign in
            </Button>
          </Link>
          <Link to="/portal">
            <Button variant="outline" className="rounded-xl">
              Candidate portal
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <ScrollToTop />
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/portal" element={<Portal />} />
          <Route path="/candidate" element={<Navigate to="/portal" replace />} />
          <Route path="/app" element={<StaffLayout />}>
            <Route index element={<Navigate to="operations" replace />} />
            <Route path="operations" element={<Operations />} />
            <Route path="candidates" element={<Candidates />} />
            <Route path="payments" element={<Payments />} />
            <Route path="allocation" element={<Allocation />} />
            <Route path="admit-cards" element={<AdmitCards />} />
            <Route path="scoring" element={<Scoring />} />
            <Route path="objections" element={<Objections />} />
            <Route path="results" element={<Results />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="departments" element={<Departments />} />
            <Route path="event-log" element={<EventLog />} />
            <Route path="engineering" element={<Engineering />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Routes>
      </ToastProvider>
    </AuthProvider>
  );
}
