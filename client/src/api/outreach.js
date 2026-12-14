import api from './axios';

export const generateOutreach = (id, language, senderName) =>
  api.post(`/outreach/${id}/generate`, {
    language,
    ...(senderName ? { senderName } : {}),
  });
