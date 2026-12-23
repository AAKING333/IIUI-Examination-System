import { http } from './apiClient.js';

/**
 * Service methods for Seating Plan management.
 */
export const seatingService = {
  getSeatingPlan: (slotId) => http.get(`/seating-plan?slot_id=${encodeURIComponent(slotId)}`),
  saveCustomPlan: (plan) => http.put('/seating-plan', plan),
  regeneratePlan: (slotId, examType = '') => {
    const params = new URLSearchParams({ slot_id: slotId });
    if (examType) params.set('exam_type', examType);
    return http.post(`/seating-plan/generate?${params.toString()}`);
  },
  applyRoomsToDatesheet: (slotId) => {
    const params = new URLSearchParams();
    if (slotId) params.set('slot_id', slotId);
    const query = params.toString();
    return http.post(`/seating-plan/apply-rooms${query ? `?${query}` : ''}`);
  },
  getExcelExportUrl: (slotId, scope = 'current', date = '') => {
    const params = new URLSearchParams({ scope });
    if (slotId) params.set('slot_id', slotId);
    if (date) params.set('date', date);
    return `/api/seating-plan/export.xlsx?${params.toString()}`;
  },
  getPdfExportUrl: (slotId, scope = 'current', date = '') => {
    const params = new URLSearchParams({ scope });
    if (slotId) params.set('slot_id', slotId);
    if (date) params.set('date', date);
    return `/api/seating-plan/export.pdf?${params.toString()}`;
  },
};
