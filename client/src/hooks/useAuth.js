import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { login, register } from '../api/auth';
import useStore from '../store';

function getAuthErrorMessage(err, fallback) {
  if (err.response?.data?.error) return err.response.data.error;
  if (!err.response && err.request) {
    return 'Cannot reach server — ensure backend is running and CORS allows this site';
  }
  return err.message || fallback;
}

export function useAuth() {
  const [loading, setLoading] = useState(false);
  const setAuth = useStore(s => s.setAuth);
  const logout  = useStore(s => s.logout);
  const navigate = useNavigate();

  async function handleLogin(email, password) {
    setLoading(true);
    try {
      const { data } = await login({ email, password });
      setAuth(data.token, data.user);
      navigate('/');
      toast.success(`Welcome back, ${data.user.name}!`);
    } catch (err) {
      toast.error(getAuthErrorMessage(err, 'Login failed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(name, email, password) {
    setLoading(true);
    try {
      const { data } = await register({ name, email, password });
      setAuth(data.token, data.user);
      navigate('/');
      toast.success('Account created!');
    } catch (err) {
      toast.error(getAuthErrorMessage(err, 'Registration failed'));
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    logout();
    navigate('/login');
    toast.success('Logged out');
  }

  return { handleLogin, handleRegister, handleLogout, loading };
}
