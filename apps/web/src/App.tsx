import { useEffect } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { BrandMark, Button, ToastProvider } from './components/ui';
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

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-5 text-foreground">
      <div className="max-w-md text-center">
        <div className="mx-auto flex size-11 items-center justify-center">
          <BrandMark className="size-11" />
        </div>
        <div className="mt-5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">404 · Page not found</div>
        <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.03em] text-slate-900">This page is not part of the cycle.</h1>
        <p className="mt-2.5 text-[13px] leading-5 text-muted-foreground">
          The link may be mistyped, or the page may have moved. Head back to the board home page, sign in as staff, or check a candidate application.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Link to="/">
            <Button>Board home</Button>
          </Link>
          <Link to="/login">
            <Button variant="outline">Staff sign in</Button>
          </Link>
          <Link to="/portal">
            <Button variant="ghost">Candidate portal</Button>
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
          </Route>
          <Route path="*" element={<NotFound />} />
        </Routes>
      </ToastProvider>
    </AuthProvider>
  );
}
