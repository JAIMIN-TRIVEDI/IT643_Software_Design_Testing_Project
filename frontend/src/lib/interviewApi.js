/**
 * API client for the live interview endpoints.
 * Delegates request headers, auth token attachment, and error normalization to `./api`.
 */
import { API_ENDPOINTS, apiFetch } from './api.js';

/** Starts a new interview session and returns the first question. */
export const startInterview = (payload) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_START, { method: 'POST', body: JSON.stringify(payload) });

/** Skips the current question. */
export const skipQuestion = (sessionId) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_SKIP, { method: 'POST', body: JSON.stringify({ sessionId }) });

/** Submits an answer and returns the evaluation plus the next question. */
export const submitAnswer = (sessionId, answer) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_FOLLOWUP, { method: 'POST', body: JSON.stringify({ sessionId, answer }) });

/** Ends (deletes) a session on the server. */
export const endSession = (sessionId) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_END(sessionId), { method: 'DELETE' });

/** Fetches the active in-progress session question and progress for reload recovery. */
export const getActiveSession = (sessionId) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_ACTIVE(sessionId), { method: 'GET' });

/** Fetches the saved report if a turn request failed after session completion. */
export const getInterviewReport = (sessionId) =>
  apiFetch(API_ENDPOINTS.INTERVIEW_REPORT(sessionId), { method: 'GET' });
