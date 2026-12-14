import api from './axios';

export const login         = (data)       => api.post('/auth/login', data);
export const register      = (data)       => api.post('/auth/register', data);
export const getMe         = ()           => api.get('/auth/me');
export const getAuthConfig = ()           => api.get('/auth/config');
export const googleLogin   = (credential) => api.post('/auth/google', { credential });
export const updateProfile = (data)       => api.patch('/auth/me', data);
