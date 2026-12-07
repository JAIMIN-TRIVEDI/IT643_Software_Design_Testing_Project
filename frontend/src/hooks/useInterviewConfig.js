import { useLocation } from 'react-router-dom';
import { INTERVIEW_DEFAULTS, STORAGE_KEYS } from '../constants/interview';

/**
 * Resolves the interview configuration.
 * Route state (set by the setup pages) wins, then localStorage, then defaults.
 *
 * @returns {{ role: string, difficulty: string, totalQuestions: number, questionCountMode: string, firstQuestion?: string, resumeId?: string, jdId?: string }}
 */
export default function useInterviewConfig() {
  const { state } = useLocation();

  return {
    role: state?.role || localStorage.getItem(STORAGE_KEYS.ROLE) || INTERVIEW_DEFAULTS.ROLE,
    difficulty:
      state?.difficulty ||
      localStorage.getItem(STORAGE_KEYS.DIFFICULTY) ||
      INTERVIEW_DEFAULTS.DIFFICULTY,
    totalQuestions:
      (typeof state?.questionCount === 'number' && state.questionCount) ||
      Number(localStorage.getItem(STORAGE_KEYS.QUESTION_COUNT)) ||
      INTERVIEW_DEFAULTS.QUESTION_COUNT,
    questionCountMode:
      state?.questionCountMode ||
      state?.questionCount ||
      localStorage.getItem(STORAGE_KEYS.QUESTION_COUNT) ||
      '6',
    firstQuestion: state?.firstQuestion || null,
    resumeId: state?.resumeId || localStorage.getItem(STORAGE_KEYS.RESUME_ID) || null,
    jdId: state?.jdId || localStorage.getItem(STORAGE_KEYS.JD_ID) || null,
  };
}
