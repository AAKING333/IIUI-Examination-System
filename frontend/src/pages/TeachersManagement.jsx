import React, { useState, useMemo } from 'react';
import Modal from '../components/Modal.jsx';
import { extractErrorMessage } from '../services/apiClient.js';

const DESIGNATIONS = [
  'Chairman',
  'Incharge DCS / Associate Professor',
  'Professor',
  'Associate Professor',
  'Assistant Professor',
  'Lecturer',
  'Visiting Faculty Member',
  'Visiting Lecturer',
  'Lab Engineer',
];

const DEPARTMENTS = [
  'Computer Science',
  'Information Technology',
  'Software Engineering',
  'Mathematics',
  'Humanities',
  'Management Sciences',
  'Islamic Studies',
];

export default function TeachersManagement({ teachers = [], onRefresh, showBanner }) {
  const [searchTerm, setSearchTerm] = useState('');
  const [designationFilter, setDesignationFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState(''); // 'assigned' | 'unassigned' | ''

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTeacher, setEditingTeacher] = useState(null);
  const [formData, setFormData] = useState({
    name: '',
    designation: 'Lecturer',
    department: 'Computer Science',
    email: '',
    phone: '',
    is_active: true,
  });

  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Statistics
  const totalFaculty = teachers.length;
  const regularCount = teachers.filter(
    (t) => !String(t.designation || '').toLowerCase().includes('visiting')
  ).length;
  const visitingCount = teachers.filter(
    (t) => String(t.designation || '').toLowerCase().includes('visiting')
  ).length;
  const totalSectionsCount = teachers.reduce((acc, t) => acc + (t.assigned_count || 0), 0);

  // Filtered list
  const filteredTeachers = useMemo(() => {
    return teachers.filter((t) => {
      const q = searchTerm.toLowerCase().trim();
      const matchSearch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        (t.email || '').toLowerCase().includes(q) ||
        (t.id || '').toLowerCase().includes(q);

      const matchDesig = !designationFilter || t.designation === designationFilter;
      const matchStatus =
        !statusFilter ||
        (statusFilter === 'assigned' && (t.assigned_count || 0) > 0) ||
        (statusFilter === 'unassigned' && (t.assigned_count || 0) === 0);

      return matchSearch && matchDesig && matchStatus;
    });
  }, [teachers, searchTerm, designationFilter, statusFilter]);

  const handleOpenAdd = () => {
    setEditingTeacher(null);
    setFormData({
      name: '',
      designation: 'Lecturer',
      department: 'Computer Science',
      email: '',
      phone: '',
      is_active: true,
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (t) => {
    setEditingTeacher(t);
    setFormData({
      name: t.name || '',
      designation: t.designation || 'Lecturer',
      department: t.department || 'Computer Science',
      email: t.email || '',
      phone: t.phone || '',
      is_active: t.is_active !== false,
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanName = (formData.name || '').trim();
    if (!cleanName || cleanName.length < 3 || !/[A-Za-z]/.test(cleanName)) {
      showBanner?.('Validation Error: Faculty member name must contain at least 3 letters.', 'danger');
      return;
    }

    setIsSubmitting(true);
    try {
      if (editingTeacher) {
        const res = await fetch(`/api/teachers/${editingTeacher.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(err, 'Failed to update faculty member.'));
        }
        showBanner?.(`Faculty member '${cleanName}' updated successfully.`, 'success');
      } else {
        const res = await fetch('/api/teachers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractErrorMessage(err, 'Failed to register faculty member.'));
        }
        showBanner?.(`Faculty member '${cleanName}' added successfully.`, 'success');
      }
      setIsModalOpen(false);
      onRefresh?.();
    } catch (err) {
      showBanner?.(err.message, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (t) => {
    if (!t) return;
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/teachers/${t.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(err, 'Failed to delete faculty member.'));
      }
      showBanner?.(`Faculty member '${t.name}' removed successfully.`, 'success');
      setDeleteConfirm(null);
      onRefresh?.();
    } catch (err) {
      showBanner?.(err.message, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getDesigBadgeStyle = (desig) => {
    const d = String(desig || '').toLowerCase();
    if (d.includes('chairman')) {
      return { background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', fontWeight: 700 };
    }
    if (d.includes('incharge') || d.includes('professor')) {
      return { background: '#e0e7ff', color: '#3730a3', border: '1px solid #c7d2fe', fontWeight: 600 };
    }
    if (d.includes('visiting')) {
      return { background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa', fontWeight: 600 };
    }
    return { background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', fontWeight: 500 };
  };

  return (
    <div className="itms-dash__main">
      <div className="itms-dash__pageHeader">
        <div>
          <h1 className="itms-dash__pageTitle">Faculty &amp; Teachers Directory</h1>
          <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--itms-text-muted)' }}>
            Official DCS Regular Faculty &amp; Visiting Faculty Members Actively Teaching in Fall 2026 Timetable
          </p>
        </div>
        <div className="toolbar__actions">
          <button type="button" className="btn btn--primary" onClick={handleOpenAdd}>
            + Add Faculty Member
          </button>
        </div>
      </div>

      <section className="itms-dash__stats">
        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Active Teaching Faculty</span>
            <span className="itms-dash__statValue">{totalFaculty}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">DCS Regular Faculty</span>
            <span className="itms-dash__statValue" style={{ color: '#15803d' }}>{regularCount}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Visiting Faculty Members</span>
            <span className="itms-dash__statValue" style={{ color: '#c2410c' }}>{visitingCount}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Total Allocated Sections</span>
            <span className="itms-dash__statValue">{totalSectionsCount}</span>
          </div>
        </article>
      </section>

      {/* Toolbar / Filters */}
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
        <div className="toolbar__search" style={{ minWidth: '240px', flex: '1 1 240px' }}>
          <input
            type="text"
            placeholder="Search by teacher name, ID, or email..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="toolbar__actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <select
            className="form-control"
            style={{ width: 'auto', fontSize: '0.82rem', fontWeight: 600 }}
            value={designationFilter}
            onChange={(e) => setDesignationFilter(e.target.value)}
          >
            <option value="">All Designations</option>
            {DESIGNATIONS.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            className="form-control"
            style={{ width: 'auto', fontSize: '0.82rem', fontWeight: 600 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All Allocation Status</option>
            <option value="assigned">Assigned to Sections</option>
            <option value="unassigned">Unassigned</option>
          </select>

          <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)', alignSelf: 'center' }}>
            {filteredTeachers.length} of {teachers.length} faculty
          </span>
        </div>
      </div>

      <div className="card-table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ width: '90px' }}>ID</th>
              <th style={{ width: '22%' }}>Name</th>
              <th style={{ width: '20%' }}>Designation</th>
              <th>Assigned Courses</th>
              <th style={{ width: '120px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredTeachers.map((t) => {
              const hasCourses = t.assigned_courses && t.assigned_courses.length > 0;
              return (
                <tr key={t.id}>
                  <td>
                    <span className="badge badge--info" style={{ fontWeight: 700 }}>
                      {t.id}
                    </span>
                  </td>
                  <td>
                    <strong style={{ fontSize: '0.92rem', color: 'var(--iiui-navy)' }}>
                      {t.name}
                    </strong>
                  </td>
                  <td>
                    <span
                      style={{
                        display: 'inline-block',
                        fontSize: '0.76rem',
                        padding: '3px 8px',
                        borderRadius: '4px',
                        ...getDesigBadgeStyle(t.designation),
                      }}
                    >
                      {t.designation || 'Visiting Faculty Member'}
                    </span>
                  </td>
                  <td>
                    {hasCourses ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                        {t.assigned_courses.map((cStr, idx) => (
                          <span
                            key={idx}
                            style={{
                              background: '#f0fdf4',
                              border: '1px solid #bbf7d0',
                              color: '#166534',
                              borderRadius: '4px',
                              padding: '2px 8px',
                              fontSize: '0.75rem',
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {cStr}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>None</span>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '6px' }}>
                      <button
                        type="button"
                        className="btn btn--sm btn--outline"
                        onClick={() => handleOpenEdit(t)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        onClick={() => setDeleteConfirm(t)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}

            {filteredTeachers.length === 0 && (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: '2rem', color: 'var(--itms-text-muted)' }}>
                  No faculty members found matching current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Teacher Modal */}
      <Modal
        isOpen={isModalOpen}
        busy={isSubmitting}
        title={editingTeacher ? `Edit Faculty Member: ${editingTeacher.name}` : 'Register New Faculty Member'}
        onClose={() => setIsModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setIsModalOpen(false)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleSubmit}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Saving...' : editingTeacher ? 'Update Faculty' : 'Add Faculty'}
            </button>
          </>
        }
      >
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div>
            <label className="form-label" style={{ fontWeight: 600 }}>
              Full Name (with title e.g. Dr. / Mr. / Engr.)
            </label>
            <input
              type="text"
              className="form-control"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              placeholder="e.g. Dr. Muhammad Adeel, Mr. Tahir Hussain"
              required
            />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 600 }}>Designation</label>
              <select
                className="form-control"
                value={formData.designation}
                onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
              >
                {DESIGNATIONS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 600 }}>Department</label>
              <select
                className="form-control"
                value={formData.department}
                onChange={(e) => setFormData({ ...formData, department: e.target.value })}
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 600 }}>Official Email</label>
              <input
                type="email"
                className="form-control"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                placeholder="e.g. name@iiu.edu.pk"
              />
            </div>

            <div className="form-group">
              <label className="form-label" style={{ fontWeight: 600 }}>Contact Number</label>
              <input
                type="text"
                className="form-control"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="e.g. 051-9019xxx"
              />
            </div>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteConfirm)}
        busy={isSubmitting}
        title="Confirm Faculty Member Deletion"
        onClose={() => setDeleteConfirm(null)}
        footer={
          <>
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
              disabled={isSubmitting || (deleteConfirm?.assigned_count || 0) > 0}
            >
              {isSubmitting ? 'Deleting...' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        {deleteConfirm && (
          <div>
            <p style={{ margin: 0, fontSize: '0.9rem' }}>
              Are you sure you want to remove <strong>{deleteConfirm.name}</strong> ({deleteConfirm.designation}, {deleteConfirm.department})?
            </p>
            {(deleteConfirm.assigned_count || 0) > 0 ? (
              <div
                style={{
                  marginTop: '0.75rem',
                  padding: '0.65rem 0.85rem',
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: '6px',
                  color: '#991b1b',
                  fontSize: '0.82rem',
                }}
              >
                <strong>Action Blocked:</strong> This instructor is currently assigned to{' '}
                <strong>{deleteConfirm.assigned_count}</strong> course section(s). You must reassign
                or delete those course allocations before removing this faculty member.
              </div>
            ) : (
              <p style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: '#64748b' }}>
                This action cannot be undone.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
