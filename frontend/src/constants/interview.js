/**
 * Shared constants and storage keys for the PrepBuddy interview flow.
 * Keeping storage keys and defaults in one place avoids typos and duplication.
 */

export const STORAGE_KEYS = Object.freeze({
  TOKEN: 'prepbuddy_token',
  USER: 'prepbuddy_user',
  THEME: 'prepbuddy_theme',
  ROLE: 'prepbuddy_role',
  DIFFICULTY: 'prepbuddy_difficulty',
  SESSION_ID: 'prepbuddy_session_id',
  QUESTION_COUNT: 'prepbuddy_question_count',
  PRACTICE_MODE: 'prepbuddy_practice_mode',
  SELECTED_SECTIONS: 'prepbuddy_selected_sections',
  RESUME_ID: 'prepbuddy_resume_id',
  RESUME_DOC: 'prepbuddy_resume_doc',
  RESUME_NAME: 'prepbuddy_resume_name',
  UPLOADED_RESUME: 'prepbuddy_uploaded_resume',
  JD_ID: 'prepbuddy_jd_id',
  JD_DOC: 'prepbuddy_jd_doc',
  JD_TEXT: 'prepbuddy_jd_text',
  JD_FILE_NAME: 'prepbuddy_jd_file_name',
  JOB_DESCRIPTION: 'prepbuddy_job_description',
  SOURCES: 'prepbuddy_sources',
  MODE: 'prepbuddy_mode',
  SESSION_MODE: 'prepbuddy_session_mode',
  SKILLS: 'prepbuddy_skills',
  FOCUS_AREAS: 'prepbuddy_focus_areas',
  INTERVIEW_TYPES: 'prepbuddy_interview_types',
  INDUSTRY: 'prepbuddy_industry',
  EXPERIENCE: 'prepbuddy_experience',
  HISTORY: 'prepbuddy_history',
  RESUME_DATA: 'prepbuddy_resume',
  SAVED_SKILLS: 'prepbuddy_saved_skills',
  CUSTOM_CONFIG: 'prepbuddy_custom_config',
});

export const INTERVIEW_DEFAULTS = Object.freeze({
  ROLE: 'Frontend Developer',
  DIFFICULTY: 'Intermediate',
  QUESTION_COUNT: 6,
  FINAL_SCORE: 0,
  RATING: 0,
});

export const INITIAL_QUESTION_TEXT = 'Loading your first interview question...';

export const QUESTION_COUNT_MODES = Object.freeze({
  THREE: '3',
  SIX: '6',
  TEN: '10',
  DYNAMIC: 'dynamic',
});

export const QUESTION_COUNT_OPTIONS = Object.freeze([
  { id: '3', label: '3 / section', count: 3, description: '3 primary questions per section' },
  { id: '6', label: '6 / section', count: 6, description: '6 primary questions per section' },
  { id: '10', label: '10 / section', count: 10, description: '10 primary questions per section' },
  { id: 'dynamic', label: 'Dynamic', count: 'dynamic', description: 'AI determines suitable count per section' },
]);

/** Question shown when the backend cannot be reached. */
export const buildFallbackQuestion = (role) =>
  `Explain the core architectural principles and state lifecycle in ${role}.`;
