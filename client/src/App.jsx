import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import useStore from './store';
import { getMe } from './api/auth.js';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import LeadDetail from './pages/LeadDetail.jsx';
import SenderNameModal from './components/auth/SenderNameModal.jsx';

function ProtectedRoute({ children }) {
  const token = useStore(s => s.token);
  const user = useStore(s => s.user);
  const setUser = useStore(s => s.setUser);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    getMe()
      .then(({ data }) => {
        if (cancelled) return;
        const nextUser = data?.user || data;
        if (nextUser?._id || nextUser?.email) {
          setUser(nextUser);
        }
      })
      .catch(() => {
        // 401 is handled by axios interceptor; keep persisted session on transient network error
      });
    return () => { cancelled = true; };
  }, [token, setUser]);

  if (!token) return <Navigate to="/login" replace />;

  return (
    <>
      {children}
      <SenderNameModal
        open={Boolean(user && !user.senderNameConfirmed)}
        blocking
        user={user}
      />
    </>
  );
}

export default function App() {
  const darkMode = useStore(s => s.darkMode);

  return (
    <div className={darkMode ? 'dark' : ''}>
      <BrowserRouter>
        <Toaster
          position="top-right"
          toastOptions={{
            style: { background: '#0d221a', color: '#f8fafc', border: '1px solid rgba(52, 211, 153, 0.25)' },
            success: { iconTheme: { primary: '#22c55e', secondary: '#0d221a' } },
            error:   { iconTheme: { primary: '#ef4444', secondary: '#0d221a' } },
          }}
        />
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
          <Route path="/leads/:id" element={<ProtectedRoute><LeadDetail /></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </div>
  );
}
