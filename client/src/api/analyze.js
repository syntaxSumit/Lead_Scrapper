import api from './axios';

export const analyzeLead = (id, language, senderName) =>
  api.post(`/analyze/${id}`, {
    ...(language ? { language } : {}),
    ...(senderName ? { senderName } : {}),
  });

export const generatePitch = (id, language, senderName) =>
  api.post(`/analyze/${id}/pitch`, {
    language,
    ...(senderName ? { senderName } : {}),
  });

export const startFullAudit = (payload = {}) =>
  api.post('/analyze/full-audit/start', payload);

export const getFullAuditStatus = () =>
  api.get('/analyze/full-audit/status');

export const stopFullAudit = () =>
  api.post('/analyze/full-audit/stop');
