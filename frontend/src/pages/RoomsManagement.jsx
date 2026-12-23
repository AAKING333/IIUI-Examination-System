import React, { useState } from 'react';
import Modal from '../components/Modal.jsx';
import NumberInput from '../components/NumberInput.jsx';

const parseColumnHeights = (raw, columns) => {
  let parts = [];
  if (Array.isArray(raw)) {
    parts = raw.map(Number);
  } else if (String(raw || '').trim()) {
    parts = String(raw)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map(Number);
  }
  if (columns > 0 && parts.length === Number(columns) && parts.every((n) => Number.isInteger(n) && n >= 1 && n <= 15)) {
    return parts;
  }
  return null;
};

const calcRoomMetrics = ({ rows, columns, room_type, column_heights }) => {
  const r = parseInt(rows, 10) || 0;
  const c = parseInt(columns, 10) || 0;
  const heights = parseColumnHeights(column_heights, c);
  const physical = heights ? heights.reduce((a, b) => a + b, 0) : r * c;
  const isLab = room_type === 'lab';
  const reserve = !isLab && physical >= 50 ? c : 0;
  const capacity = Math.max(0, physical - reserve);
  return {
    capacity,
    reserve_capacity: reserve,
    total_usable_seats: capacity + reserve,
    physical,
    heights,
  };
};

const defaultForm = (room_type = 'hall') => ({
  name: '',
  department: 'CS',
  rows: 5,
  columns: 8,
  invigilators_required: 1,
  room_type,
  column_heights: '',
});

export default function RoomsManagement({ rooms = [], onRefresh, showBanner }) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState(null);
  const [formData, setFormData] = useState(defaultForm());
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [venueFilter, setVenueFilter] = useState(''); // '' | 'hall' | 'lab'

  const totalRegularCapacity = rooms.reduce((acc, r) => acc + Number(r.capacity || 0), 0);
  const totalReserve = rooms.reduce((acc, r) => acc + Number(r.reserve_capacity || 0), 0);
  const totalUsableCapacity = rooms.reduce(
    (acc, r) => acc + Number(r.total_usable_seats ?? (Number(r.capacity || 0) + Number(r.reserve_capacity || 0))),
    0
  );

  const labRooms = rooms.filter((r) => r.room_type === 'lab' || String(r.name || '').toLowerCase().includes('lab'));
  const hallRooms = rooms.filter((r) => r.room_type !== 'lab' && !String(r.name || '').toLowerCase().includes('lab'));

  const visibleRooms = rooms.filter((r) => {
    const isLab = r.room_type === 'lab' || String(r.name || '').toLowerCase().includes('lab');
    if (venueFilter === 'lab') return isLab;
    if (venueFilter === 'hall') return !isLab;
    return true;
  });

  const handleOpenAdd = (defaultType = 'hall') => {
    setEditingRoom(null);
    if (defaultType === 'lab') {
      const labNums = rooms
        .map((r) => {
          const match = (r.name || '').match(/Lab\s*(\d+)/i);
          return match ? parseInt(match[1], 10) : 0;
        })
        .filter(Boolean);
      const nextNum = labNums.length ? Math.max(...labNums) + 1 : 1;
      setFormData({
        name: `Lab ${nextNum}`,
        department: 'CS',
        rows: 5,
        columns: 8,
        invigilators_required: 1,
        room_type: 'lab',
        column_heights: '',
      });
    } else {
      setFormData(defaultForm('hall'));
    }
    setIsModalOpen(true);
  };

  const handleOpenEdit = (room) => {
    setEditingRoom(room);
    setFormData({
      name: room.name || '',
      department: room.department || 'CS',
      rows: Number(room.rows || 0),
      columns: Number(room.columns || 0),
      invigilators_required: Number(room.invigilators_required || 1),
      room_type: room.room_type || (String(room.name || '').toLowerCase().includes('lab') ? 'lab' : 'hall'),
      column_heights: Array.isArray(room.column_heights) ? room.column_heights.join(', ') : '',
    });
    setIsModalOpen(true);
  };

  const handleDimensionsChange = (rows, cols) => {
    const r = parseInt(rows, 10) || 0;
    const c = parseInt(cols, 10) || 0;
    setFormData((prev) => ({
      ...prev,
      rows: r,
      columns: c,
      column_heights: '',
    }));
  };

  const handleColumnHeightsChange = (raw) => {
    setFormData((prev) => {
      const next = { ...prev, column_heights: raw };
      const parts = parseColumnHeights(raw, prev.columns);
      if (parts) {
        next.rows = Math.max(...parts);
      }
      return next;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      showBanner('Validation Error: Room name is required.', 'danger');
      return;
    }
    const rows = Number(formData.rows);
    const cols = Number(formData.columns);

    if (rows <= 0 || cols <= 0) {
      showBanner('Validation Error: Rows and columns must be greater than 0.', 'danger');
      return;
    }
    if (rows > 15) {
      showBanner(`Validation Error: Number of rows cannot exceed 15 (provided: ${rows}). Maximum allowed rows is 15.`, 'danger');
      return;
    }
    if (cols > 11) {
      showBanner(`Validation Error: Number of columns cannot exceed 11 (provided: ${cols}). Maximum allowed columns is 11.`, 'danger');
      return;
    }

    let columnHeights = null;
    if (String(formData.column_heights || '').trim()) {
      const parts = String(formData.column_heights).split(',').map((part) => part.trim()).filter(Boolean);
      columnHeights = parts.map(Number);
      if (columnHeights.length !== cols) {
        showBanner(`Validation Error: Column heights must provide exactly ${cols} values (provided: ${columnHeights.length}).`, 'danger');
        return;
      }
      if (!columnHeights.every((n) => Number.isInteger(n) && n >= 1 && n <= rows && n <= 15)) {
        showBanner(`Validation Error: Each column height must be between 1 and ${Math.min(rows, 15)} seats.`, 'danger');
        return;
      }
    }

    const metrics = calcRoomMetrics({ rows, columns: cols, room_type: formData.room_type, column_heights: columnHeights || '' });
    if (metrics.physical > 165) {
      showBanner(`Validation Error: Room capacity cannot exceed 165 seats (calculated: ${metrics.physical}). Maximum capacity is 15 rows × 11 columns (165 seats).`, 'danger');
      return;
    }
    if (metrics.physical < 1) {
      showBanner('Validation Error: Room capacity must be at least 1 seat.', 'danger');
      return;
    }

    const payload = {
      name: formData.name.trim(),
      department: (formData.department || '').trim() || 'CS',
      rows: rows,
      columns: cols,
      invigilators_required: Number(formData.invigilators_required || 1),
      room_type: formData.room_type,
    };
    if (columnHeights) {
      payload.column_heights = columnHeights;
    } else if (editingRoom) {
      payload.column_heights = [];
    } else {
      delete payload.column_heights;
    }

    setIsSubmitting(true);
    try {
      if (editingRoom) {
        const res = await fetch(`/api/rooms/${editingRoom.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          const errMsg = typeof errData.detail === 'string' ? errData.detail : (Array.isArray(errData.detail) ? errData.detail.map(d => d.msg).join(', ') : 'Update failed');
          throw new Error(errMsg);
        }
        showBanner(`Room "${payload.name}" updated successfully.`, 'success');
      } else {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          const errMsg = typeof errData.detail === 'string' ? errData.detail : (Array.isArray(errData.detail) ? errData.detail.map(d => d.msg).join(', ') : 'Creation failed');
          throw new Error(errMsg);
        }
        showBanner(`Room "${payload.name}" added successfully.`, 'success');
      }
      setIsModalOpen(false);
      onRefresh();
    } catch (err) {
      showBanner(`Operation failed: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (roomId) => {
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/rooms/${roomId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await res.text());
      showBanner('Room removed successfully.', 'success');
      setDeleteConfirm(null);
      onRefresh();
    } catch (err) {
      showBanner(`Delete failed: ${err.message}`, 'danger');
    } finally {
      setIsSubmitting(false);
    }
  };

  const metrics = calcRoomMetrics(formData);

  return (
    <div className="itms-dash__main">
      <div className="itms-dash__pageHeader">
        <div>
          <h1 className="itms-dash__pageTitle">Examination Rooms &amp; Capacity Management</h1>
        </div>
        <div className="toolbar__actions" style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className="btn btn--outline"
            style={{ borderColor: 'var(--iiui-green-700, #15803d)', color: 'var(--iiui-green-700, #15803d)', fontWeight: 600 }}
            onClick={() => handleOpenAdd('lab')}
          >
            + Add Computer Lab
          </button>
          <button type="button" className="btn btn--primary" onClick={() => handleOpenAdd('hall')}>
            + Add Room / Hall
          </button>
        </div>
      </div>

      <section className="itms-dash__stats">
        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Configured Venues</span>
            <span className="itms-dash__statValue">{rooms.length}</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Total Regular Capacity</span>
            <span className="itms-dash__statValue">{totalRegularCapacity} seats</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Reserve Buffer Seats</span>
            <span className="itms-dash__statValue">+{totalReserve} seats</span>
          </div>
        </article>

        <article className="itms-dash__statCard">
          <div className="itms-dash__statBody">
            <span className="itms-dash__statLabel">Total Usable Capacity</span>
            <span className="itms-dash__statValue">{totalUsableCapacity} seats</span>
          </div>
        </article>
      </section>

      <div className="toolbar" style={{ gap: '0.5rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
          <button
            type="button"
            style={{
              padding: '5px 12px',
              fontSize: '0.8rem',
              fontWeight: 600,
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              background: venueFilter === '' ? '#ffffff' : 'transparent',
              color: venueFilter === '' ? 'var(--iiui-navy)' : '#64748b',
              boxShadow: venueFilter === '' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
            onClick={() => setVenueFilter('')}
          >
            All Venues ({rooms.length})
          </button>
          <button
            type="button"
            style={{
              padding: '5px 12px',
              fontSize: '0.8rem',
              fontWeight: 600,
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              background: venueFilter === 'hall' ? '#ffffff' : 'transparent',
              color: venueFilter === 'hall' ? 'var(--iiui-navy)' : '#64748b',
              boxShadow: venueFilter === 'hall' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
            onClick={() => setVenueFilter('hall')}
          >
            Examination Halls ({hallRooms.length})
          </button>
          <button
            type="button"
            style={{
              padding: '5px 12px',
              fontSize: '0.8rem',
              fontWeight: 600,
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              background: venueFilter === 'lab' ? '#ffffff' : 'transparent',
              color: venueFilter === 'lab' ? '#166534' : '#64748b',
              boxShadow: venueFilter === 'lab' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
            onClick={() => setVenueFilter('lab')}
          >
            Computer Labs ({labRooms.length})
          </button>
        </div>
        <span style={{ fontSize: '0.8rem', color: 'var(--itms-text-muted)' }}>
          Showing {visibleRooms.length} of {rooms.length} venues
        </span>
      </div>

      <div className="card-table-wrapper">
        <table className="data-table data-table--wide data-table--sticky-actions">
          <thead>
            <tr>
              <th>Dept</th>
              <th>Room / Hall</th>
              <th>Category</th>
              <th>Grid Dimensions</th>
              <th>Regular Capacity</th>
              <th>Reserve Buffer</th>
              <th>Total Usable Seats</th>
              <th>Required Invigilators</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleRooms.map((r) => {
              const regular = Number(r.capacity || 0);
              const reserve = Number(r.reserve_capacity || 0);
              const totalUsable = Number(r.total_usable_seats ?? regular + reserve);
              const isLab = r.room_type === 'lab' || String(r.name || '').toLowerCase().includes('lab');
              const heights = Array.isArray(r.column_heights) && r.column_heights.length ? r.column_heights : [];
              const heightGroups = {};
              heights.forEach((h) => { heightGroups[h] = (heightGroups[h] || 0) + 1; });
              const heightSummary = Object.entries(heightGroups)
                .sort((a, b) => Number(b[0]) - Number(a[0]))
                .map(([h, count]) => `${count} × ${h} seats`)
                .join(' + ');
              return (
                <tr key={r.id}>
                  <td>
                    <span className="badge badge--info" style={{ fontWeight: 700 }}>{r.department || 'CS'}</span>
                  </td>
                  <td>
                    <div style={{ fontWeight: 700, color: 'var(--iiui-navy)' }}>{r.name}</div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>{r.id}</div>
                  </td>
                  <td>
                    {isLab ? (
                      <span className="badge badge--success" style={{ fontWeight: 600 }}>Computer Lab</span>
                    ) : (
                      <span className="badge badge--secondary" style={{ fontWeight: 600 }}>Examination Hall</span>
                    )}
                  </td>
                  <td>
                    {r.rows} Rows &times; {r.columns} Columns
                    {heightSummary && (
                      <div style={{ fontSize: '0.72rem', color: 'var(--itms-text-muted)' }}>
                        Irregular: {heightSummary}
                      </div>
                    )}
                  </td>
                  <td><strong>{regular}</strong> seats</td>
                  <td>{reserve > 0 ? `+${reserve} reserve` : '0 reserve'}</td>
                  <td><strong>{totalUsable}</strong> seats</td>
                  <td>
                    <span className="badge badge--outline" style={{ fontWeight: 700 }}>
                      {Number(r.invigilators_required || 1)} {Number(r.invigilators_required || 1) === 1 ? 'Invigilator' : 'Invigilators'}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                      <button
                        type="button"
                        className="btn btn--outline btn--sm"
                        onClick={() => handleOpenEdit(r)}
                        title="Edit room configuration"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        onClick={() => setDeleteConfirm(r)}
                        title="Delete room"
                        disabled={rooms.length <= 1}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {rooms.length === 0 && (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '2rem' }}>
                  No examination rooms configured. Click "Add New Room" above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Modal */}
      <Modal
        isOpen={isModalOpen}
        title={editingRoom ? `Edit Room: ${editingRoom.name}` : 'Add Examination Room'}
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
              {isSubmitting ? 'Saving...' : editingRoom ? 'Update Room' : 'Create Room'}
            </button>
          </>
        }
      >
        <form onSubmit={handleSubmit}>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Room / Hall Name</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Room 25 or Lab 2"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                required
              />
            </div>
            <div className="form-group">
              <label className="form-label">Department</label>
              <select
                className="form-control"
                value={formData.department || 'CS'}
                onChange={(e) => setFormData({ ...formData, department: e.target.value })}
              >
                <option value="CS">CS Dept</option>
                <option value="IT">IT Dept</option>
                <option value="CS/IT">CS/IT</option>
              </select>
            </div>
          </div>

          <div className="form-group" style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', marginBottom: '1rem' }}>
            <label className="form-label" style={{ fontWeight: 700, color: 'var(--iiui-navy)', marginBottom: '0.4rem', display: 'block' }}>
              Venue Category / Type
            </label>
            <div style={{ display: 'flex', gap: '20px', marginTop: '0.3rem', flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '0.88rem', color: formData.room_type !== 'lab' ? 'var(--iiui-navy)' : '#64748b' }}>
                <input
                  type="radio"
                  name="room_type_picker"
                  checked={formData.room_type !== 'lab'}
                  onChange={() => {
                    setFormData((prev) => ({
                      ...prev,
                      room_type: 'hall',
                      name: prev.name.startsWith('Lab') ? '' : prev.name,
                      rows: prev.rows || 7,
                      columns: prev.columns || 5,
                      column_heights: '',
                    }));
                  }}
                />
                Examination Hall (Room)
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '0.88rem', color: formData.room_type === 'lab' ? '#166534' : '#64748b' }}>
                <input
                  type="radio"
                  name="room_type_picker"
                  checked={formData.room_type === 'lab'}
                  onChange={() => {
                    const labNums = rooms
                      .map((r) => {
                        const m = (r.name || '').match(/Lab\s*(\d+)/i);
                        return m ? parseInt(m[1], 10) : 0;
                      })
                      .filter(Boolean);
                    const nextNum = labNums.length ? Math.max(...labNums) + 1 : 1;
                    setFormData((prev) => ({
                      ...prev,
                      room_type: 'lab',
                      name: prev.name && !prev.name.startsWith('Room') ? prev.name : `Lab ${nextNum}`,
                      rows: 5,
                      columns: 8,
                      invigilators_required: 1,
                      column_heights: '',
                    }));
                  }}
                />
                Computer Lab (Lab)
              </label>
            </div>
            <small style={{ color: 'var(--itms-text-muted)', fontSize: '0.76rem', display: 'block', marginTop: '4px' }}>
              {formData.room_type === 'lab'
                ? 'Computer Labs are dedicated venues for practical exams (default 5×8 = 40 capacity, 0 reserve buffer).'
                : 'Standard halls for written papers. Buffer seats available for 50+ capacity halls.'}
            </small>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Required Invigilators</label>
              <NumberInput
                min={1}
                max={10}
                value={formData.invigilators_required}
                onChange={(count) => setFormData((prev) => ({ ...prev, invigilators_required: count }))}
                required
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Number of Rows (Max 15)</label>
              <NumberInput
                min={1}
                max={15}
                value={formData.rows}
                onChange={(rows) => handleDimensionsChange(rows, formData.columns)}
                required
              />
            </div>
            <div className="form-group">
              <label className="form-label">Number of Columns (Max 11)</label>
              <NumberInput
                min={1}
                max={11}
                value={formData.columns}
                onChange={(columns) => handleDimensionsChange(formData.rows, columns)}
                required
              />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Column Heights (optional, physical seats per column)</label>
            <input
              type="text"
              className="form-control"
              placeholder="e.g. 8, 8, 8, 8, 7, 7, 7, 7"
              value={formData.column_heights || ''}
              onChange={(e) => handleColumnHeightsChange(e.target.value)}
            />
            <span className="form-hint">
              Leave blank for a uniform grid. Buffer seat is still reserved per column in 50+ seat halls.
            </span>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Regular Capacity (auto-calculated)</label>
              <input
                type="text"
                className="form-control"
                value={`${metrics.capacity} seats`}
                readOnly
                tabIndex={-1}
                style={{ background: '#f1f5f9', fontWeight: 700 }}
              />
              <span className="form-hint">
                Auto: {metrics.heights ? 'sum of column heights' : `Rows × Columns (${Number(formData.rows || 0)} × ${Number(formData.columns || 0)} = ${metrics.physical})`}, minus auto buffer.
              </span>
            </div>
            <div className="form-group">
              <label className="form-label">Reserve Buffer (auto-calculated)</label>
              <input
                type="text"
                className="form-control"
                value={`${metrics.reserve_capacity} seats`}
                readOnly
                tabIndex={-1}
                style={{ background: '#f1f5f9', fontWeight: 700 }}
              />
              <span className="form-hint">
                Auto: 1 buffer seat per column for halls with 50+ grid seats; 0 for labs/smaller halls.
              </span>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Total Usable Seats (auto-calculated)</label>
            <input
              type="text"
              className="form-control"
              value={`${metrics.total_usable_seats} seats`}
              readOnly
              tabIndex={-1}
              style={{ background: '#f1f5f9', fontWeight: 700 }}
            />
            <span className="form-hint">Regular Capacity + Reserve Buffer = physical grid seats ({metrics.physical}).</span>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteConfirm)}
        title="Confirm Room Deletion"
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
              onClick={() => handleDelete(deleteConfirm.id)}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Deleting...' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: '0.88rem' }}>
          Are you sure you want to delete <strong>{deleteConfirm?.name}</strong> (Regular:{' '}
          {deleteConfirm?.capacity}, Reserve: {deleteConfirm?.reserve_capacity || 0}, Total usable:{' '}
          {(deleteConfirm?.capacity || 0) + (deleteConfirm?.reserve_capacity || 0)})?
        </p>
        <p style={{ marginTop: '0.6rem', fontSize: '0.8rem', color: 'var(--itms-danger)' }}>
          This will invalidate any cached seating plan allocations containing this room.
        </p>
      </Modal>
    </div>
  );
}

