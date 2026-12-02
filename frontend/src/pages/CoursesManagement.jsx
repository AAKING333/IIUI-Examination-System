import React, { useState } from 'react';
import Modal from '../components/Modal.jsx';
import { extractErrorMessage } from '../services/apiClient.js';

export const cleanCourseTitle = (title) => {
  if (!title) return '';
  return String(title)
    .replace(/\s*\((?:repeater(?:\s*class)?|repeater\s*\/\s*elective|elective)\)/gi, '')
    .trim();
};

export default function CoursesManagement({ courses = [], onRefresh, showBanner }) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCourse, setEditingCourse] = useState(null);
  const [formData, setFormData] = useState({
    code: '',
    title: '',
    credit_hours: 3,
    is_lab: false,
  });
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [creditFilter, setCreditFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const totalRegular = courses.reduce((acc, c) => acc + (c.regular_students || 0), 0);
  const totalBack = courses.reduce((acc, c) => acc + (c.back_students || 0), 0);

  const creditOptions = React.useMemo(
    () => Array.from(new Set(courses.map((c) => c.credit_hours || 3))).sort((a, b) => a - b),
    [courses]
  );

  const visibleCourses = React.useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return courses.filter((c) => {
      if (creditFilter && String(c.credit_hours || 3) !== creditFilter) return false;
      if (typeFilter === 'lab' && !c.is_lab) return false;
      if (typeFilter === 'theory' && c.is_lab) return false;
      if (term && !`${c.code} ${cleanCourseTitle(c.title)}`.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [courses, creditFilter, typeFilter, searchTerm]);

  const handleOpenAdd = () => {
    setEditingCourse(null);
    setFormData({
      code: '',
      title: '',
      credit_hours: 3,
      is_lab: false,
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (course) => {
    setEditingCourse(course);
    setFormData({
      code: course.code,
      title: cleanCourseTitle(course.title),
      credit_hours: course.credit_hours || 3,
      is_lab: Boolean(course.is_lab),
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanCode = (formData.code || '').trim().toUpperCase();
    const cleanTitle = cleanCourseTitle(formData.title || '');

    if (!cleanCode) {
      showBanner('Validation Error: Course code is required.', 'danger');
      return;
    }
    if (cleanCode.length < 2 || !/[A-Za-z]/.test(cleanCode)) {
      showBanner('Validation Error: Course code must contain letters (e.g. CS101).', 'danger');
      return;
    }
    if (!cleanTitle || cleanTitle.length < 3) {
      showBanner('Validation Error: Course title must be at least 3 characters long.', 'danger');
      return;
    }
    if (!/[A-Za-z]/.test(cleanTitle)) {
      showBanner('Validation Error: Course title must contain letters and cannot be purely numeric.', 'danger');
      return;
    }

    const cr = parseInt(formData.credit_hours, 10);
    if (isNaN(cr) || cr < 1 || cr > 6) {
      showBanner('Validation Error: Credit hours must be an integer between 1 and 6.', 'danger');
      return;
    }

    if (!editingCourse && courses.some((c) => c.code.toUpperCase() === cleanCode)) {
      showBanner(`Validation Error: Course with code '${cleanCode}' already exists.`, 'danger');
      return;
    }

    setIsSubmitting(true);
    try {
      if (editingCourse) {
        const res = await fetch(`/api/courses/${editingCourse.code}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: cleanTitle,
            credit_hours: cr,
            is_lab: Boolean(formData.is_lab),
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(errData, 'Course update failed.'));
        }
        showBanner(`Course ${editingCourse.code} updated successfully.`, 'success');
      } else {
        const res = await fetch('/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: cleanCode,
            title: cleanTitle,
            credit_hours: cr,
            is_lab: Boolean(formData.is_lab),
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(errData, 'Course creation failed.'));
        }
        showBanner(`Course ${cleanCode} created successfully.`, 'success');
      }
      setIsModalOpen(false);
      onRefresh();
    } catch (err) {
      showBanner(err.message, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (code) => {
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/courses/${code}`, { method: 'DELETE' });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(errData, 'Course deletion failed.'));
      }
      showBanner(`Course ${code} deleted successfully.`, 'success');
      setDeleteConfirm(null);
      onRefresh();
    } catch (err) {
      showBanner(err.message, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="itms-dash__main">
      <div className="itms-dash__pageHeader">
        <div>
          <h1 className="itms-dash__pageTitle">Academic Courses Directory</h1>
        </div>
        <div className="toolbar__actions">
          <button type="button" className="btn btn--primary" onClick={handleOpenAdd}>
            + Add New Course
          </button>
        </div>
      </div>

      <section className="itms-dash__stats">
        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Courses Registered</span>
            <span className="itms-dash__statValue">{courses.length}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Regular Enrolments</span>
            <span className="itms-dash__statValue">{totalRegular}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Repeater Registrations</span>
            <span className="itms-dash__statValue">{totalBack}</span>
          </div>
        </article>
      </section>

      <div className="toolbar" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', flex: '1 1 auto' }}>
          <div className="toolbar__search" style={{ minWidth: '240px', flex: '1 1 240px' }}>
            <input
              type="search"
              placeholder="Search by course code or title..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              aria-label="Search courses by code or title"
            />
          </div>
          <select
            className="form-control"
            style={{ width: 'auto', fontSize: '0.82rem', fontWeight: 600 }}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by paper type"
          >
            <option value="">All Paper Types</option>
            <option value="theory">Theory Papers Only</option>
            <option value="lab">Practical Labs Only</option>
          </select>
          <select
            className="form-control"
            style={{ width: 'auto', fontSize: '0.82rem', fontWeight: 600 }}
            value={creditFilter}
            onChange={(e) => setCreditFilter(e.target.value)}
            aria-label="Filter by credit hours"
          >
            <option value="">All Credit Hours</option>
            {creditOptions.map((cr) => (
              <option key={cr} value={cr}>
                {cr} Cr. Hrs
              </option>
            ))}
          </select>
        </div>
        <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
          {visibleCourses.length} of {courses.length} courses
        </span>
      </div>

      <div className="card-table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ width: '130px' }}>Course Code</th>
              <th>Course Title</th>
              <th style={{ width: '140px', textAlign: 'center' }}>Credit Hours</th>
              <th style={{ width: '220px' }}>Enrolment Status</th>
              <th style={{ width: '140px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleCourses.map((c) => (
              <tr key={c.code}>
                <td>
                  <span className="badge badge--info" style={{ fontWeight: 700, letterSpacing: '0.5px' }}>
                    {c.code}
                  </span>
                </td>
                <td>
                  <strong style={{ fontSize: '0.94rem', color: 'var(--iiui-navy)' }}>{cleanCourseTitle(c.title)}</strong>
                  {c.is_lab ? (
                    <span className="badge badge--warning" style={{ marginLeft: 8 }}>Practical Lab</span>
                  ) : (
                    <span className="badge badge--secondary" style={{ marginLeft: 8, backgroundColor: '#f1f5f9', color: '#475569' }}>Theory Paper</span>
                  )}
                </td>
                <td style={{ textAlign: 'center' }}>
                  <span
                    className="badge badge--muted"
                    style={{ fontSize: '0.82rem', fontWeight: 700, padding: '3px 10px', backgroundColor: '#f1f5f9' }}
                  >
                    {c.credit_hours || 3} Cr. Hrs
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="badge badge--success" style={{ fontSize: '0.74rem' }}>
                      {c.regular_students || 0} Regular
                    </span>
                    {c.back_students > 0 && (
                      <span className="badge badge--warning" style={{ fontSize: '0.74rem' }}>
                        {c.back_students} Repeater
                      </span>
                    )}
                  </div>
                </td>
                <td style={{ textAlign: 'right' }}>
                  <div style={{ display: 'inline-flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="btn btn--sm btn--outline"
                      onClick={() => handleOpenEdit(c)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm btn--danger"
                      onClick={() => setDeleteConfirm(c.code)}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {visibleCourses.length === 0 && (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: '2rem', color: 'var(--itms-text-muted)' }}>
                  {courses.length === 0
                    ? 'No courses registered yet.'
                    : searchTerm.trim()
                      ? `No courses match "${searchTerm.trim()}".`
                      : 'No courses match the selected filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Course Modal */}
      <Modal
        isOpen={isModalOpen}
        title={editingCourse ? `Edit Course ${editingCourse.code}` : 'Add New Academic Course'}
        onClose={() => setIsModalOpen(false)}
      >
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
          <div>
            <label className="form-label" style={{ fontWeight: 600 }}>Course Code</label>
            <input
              type="text"
              className="form-control"
              value={formData.code}
              onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
              placeholder="e.g. CS101, IT201, MA101"
              required
              disabled={!!editingCourse}
            />
          </div>

          <div>
            <label className="form-label" style={{ fontWeight: 600 }}>Course Title</label>
            <input
              type="text"
              className="form-control"
              value={formData.title}
              onChange={(e) => setFormData({ ...formData, title: e.target.value })}
              placeholder="e.g. Introduction to Programming"
              required
            />
          </div>

          <div>
            <label className="form-label" style={{ fontWeight: 600 }}>Credit Hours</label>
            <input
              type="number"
              min="1"
              max="6"
              className="form-control"
              value={formData.credit_hours}
              onChange={(e) => setFormData({ ...formData, credit_hours: e.target.value })}
              placeholder="e.g. 3 or 4"
              required
            />
            <small style={{ color: 'var(--itms-text-muted)', fontSize: '0.78rem' }}>
              Standard university theory/lab course credit weight (e.g. 2, 3, or 4).
            </small>
          </div>

          <div className="form-group" style={{ background: '#f8fafc', padding: '14px 16px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }}>
            <label className="form-label" style={{ fontWeight: 700, color: 'var(--iiui-navy)', marginBottom: '0.45rem', display: 'block' }}>
              Examination / Paper Type
            </label>
            <div style={{ display: 'flex', gap: '20px', marginTop: '0.35rem', flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '0.9rem', color: !formData.is_lab ? 'var(--iiui-navy)' : '#64748b' }}>
                <input
                  type="radio"
                  name="paper_type"
                  checked={!formData.is_lab}
                  onChange={() => setFormData({ ...formData, is_lab: false })}
                />
                Theory Paper (Examination Hall)
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '0.9rem', color: formData.is_lab ? '#b45309' : '#64748b' }}>
                <input
                  type="radio"
                  name="paper_type"
                  checked={Boolean(formData.is_lab)}
                  onChange={() => setFormData({ ...formData, is_lab: true })}
                />
                Practical Lab (Computer Lab)
              </label>
            </div>
            <small style={{ color: 'var(--itms-text-muted)', fontSize: '0.78rem', display: 'block', marginTop: '6px' }}>
              {formData.is_lab
                ? 'Scheduled in Computer Labs (Lab 2–7). Handled under lab-scheduling rules.'
                : 'Scheduled in Standard Examination Halls (Room 26, 18, 21, 25, 27, 28) with alternate roll seating.'}
            </small>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '1rem' }}>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setIsModalOpen(false)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : editingCourse ? 'Save Changes' : 'Create Course'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!deleteConfirm}
        title="Confirm Course Deletion"
        onClose={() => setDeleteConfirm(null)}
      >
        <div>
          <p style={{ margin: '0 0 1rem', fontSize: '0.92rem', color: 'var(--itms-text)' }}>
            Are you sure you want to delete course <strong>{deleteConfirm}</strong>? This will remove all
            associated instructor assignments and student enrolments.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setDeleteConfirm(null)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => handleDelete(deleteConfirm)}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Deleting...' : 'Delete Course'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
