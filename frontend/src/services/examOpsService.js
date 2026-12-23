import { http } from './apiClient.js';

/**
 * Service methods for Exam Operations (Invigilation Duties, UMC Reports, Roll Slips, Verifications).
 */
export const examOpsService = {
  // Invigilation Duties
  getDuties: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return http.get(`/invigilation/duties${qs ? `?${qs}` : ''}`);
  },
  getRoster: () => http.get('/invigilation/roster'),
  getFaculty: () => http.get('/invigilation/faculty'),
  getSlotRequirements: (slotId) =>
    http.get(`/invigilation/slots/${encodeURIComponent(slotId)}/requirements`),
  generateDuties: (options = {}) =>
    http.post('/invigilation/generate', {
      slot_ids: [],
      preserve_manual: true,
      duty_cap: 4,
      release_invalid_manual: false,
      ...options,
    }),
  recalculateDuties: (options = {}) =>
    http.post('/invigilation/recalculate', {
      slot_ids: [],
      preserve_manual: true,
      duty_cap: 4,
      release_invalid_manual: false,
      ...options,
    }),
  createDuty: (data) => http.post('/invigilation/duties', data),
  updateDuty: (id, data) => http.patch(`/invigilation/duties/${encodeURIComponent(id)}`, data),
  swapDuties: (sourceDutyId, targetDutyId) =>
    http.post('/invigilation/duties/swap', {
      source_duty_id: sourceDutyId,
      target_duty_id: targetDutyId,
    }),
  deleteDuty: (id) => http.delete(`/invigilation/duties/${encodeURIComponent(id)}`),

  // Manual ECR shift overrides & swaps
  setEcrShiftOverride: (examDate, shift, instructor) =>
    http.post('/invigilation/ecr-overrides', {
      exam_date: examDate,
      shift,
      instructor,
    }),
  swapEcrShifts: (examDate) =>
    http.post('/invigilation/ecr-overrides/swap', { exam_date: examDate }),
  clearEcrShiftOverride: (examDate, shift) =>
    http.delete(
      `/invigilation/ecr-overrides/${encodeURIComponent(examDate)}/${encodeURIComponent(shift)}`
    ),

  // Teacher leave / unavailability
  listUnavailability: () => http.get('/invigilation/unavailability'),
  addUnavailability: (data) => http.post('/invigilation/unavailability', data),
  deleteUnavailability: (id) =>
    http.delete(`/invigilation/unavailability/${encodeURIComponent(id)}`),

  // Faculty policy (roles, duty caps, admin-added teachers)
  getFacultyPolicy: () => http.get('/invigilation/faculty-policy'),
  saveFacultyPolicy: (data) => http.post('/invigilation/faculty-policy', data),
  deleteFacultyPolicy: (instructor) =>
    http.delete(`/invigilation/faculty-policy/${encodeURIComponent(instructor)}`),

  // Invigilation & Exam Summary PDFs & Excel
  getDailySummaryPdfUrl: () => '/api/invigilation/export/daily-summary.pdf',
  getDailySummaryXlsxUrl: () => '/api/invigilation/export/daily-summary.xlsx',
  getWorkloadEcrPdfUrl: () => '/api/invigilation/export/workload-ecr.pdf',
  getWorkloadEcrXlsxUrl: () => '/api/invigilation/export/workload-ecr.xlsx',
  getFacultySchedulesPdfUrl: () => '/api/invigilation/export/faculty-schedules.pdf',
  getFacultySchedulesXlsxUrl: () => '/api/invigilation/export/faculty-schedules.xlsx',
  getCombinedReportsXlsxUrl: () => '/api/invigilation/export/all-reports.xlsx',

  // UMC Reports
  getUMCReports: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return http.get(`/umc${qs ? `?${qs}` : ''}`);
  },
  getUMCReport: (id) => http.get(`/umc/${encodeURIComponent(id)}`),
  createUMCReport: (data) => http.post('/umc', data),
  updateUMCReport: (id, data) => http.patch(`/umc/${encodeURIComponent(id)}`, data),
  getUMCPdfUrl: (id) => `/api/umc/${encodeURIComponent(id)}/pdf`,

  // Verifications & Slips
  getVerifications: (search = '') => {
    return http.get(`/student-verifications${search ? `?search=${encodeURIComponent(search)}` : ''}`);
  },
  getRollSlip: (rollNo) => http.get(`/roll-slip/${encodeURIComponent(rollNo)}`),
  getRollSlipPdfUrl: (rollNo) => `/api/roll-slip/${encodeURIComponent(rollNo)}/pdf`,
  getAllRollSlipsPdfUrl: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return `/api/roll-slips/all-pdf${qs ? `?${qs}` : ''}`;
  },
};
