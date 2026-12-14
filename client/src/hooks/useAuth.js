import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { login, register, googleLogin, updateProfile } from '../api/auth';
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
  const setUser = useStore(s => s.setUser);
  const logout  = useStore(s => s.logout);
  const navigate = useNavigate();

  async function handleLogin(email, password) {
    setLoading(true);
    try {
      const { data } = await login({ email, password });
      setAuth(data.token, data.user);
      navigate('/');
      const displayName = data.user?.senderName || data.user?.name || 'there';
      toast.success(`Welcome back, ${displayName}!`);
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

  async function handleGoogleLogin(credential) {
    setLoading(true);
    try {
      const { data } = await googleLogin(credential);
      setAuth(data.token, data.user);
      navigate('/');
      const displayName = data.user?.senderName || data.user?.name;
      toast.success(displayName ? `Signed in as ${displayName}` : 'Signed in with Google!');
      return data;
    } catch (err) {
      toast.error(getAuthErrorMessage(err, 'Google sign-in failed'));
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function handleUpdateSenderName(senderName) {
    const clean = String(senderName || '').trim();
    if (!clean) {
      toast.error('Please enter your name for outreach messages');
      return null;
    }
    setLoading(true);
    try {
      const { data } = await updateProfile({ senderName: clean });
      const nextUser = data?.user || data;
      setUser(nextUser);
      toast.success(`Outreach name saved: "I'm ${nextUser?.senderName || clean}"`);
      return nextUser;
    } catch (err) {
      toast.error(getAuthErrorMessage(err, 'Could not update sender name'));
      return null;
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    logout();
    navigate('/login');
    toast.success('Logged out');
  }

  return {
    handleLogin,
    handleRegister,
    handleGoogleLogin,
    handleUpdateSenderName,
    handleLogout,
    loading,
  };
}
