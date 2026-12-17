import { X } from 'lucide-react';
export default function ConfirmModal({ open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm, onClose, danger = false, confirmDisabled = false }) {
  if (!open) return null;
  return <div className="modal-backdrop" onMouseDown={onClose}><div className="modal-card glass-panel" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title" onMouseDown={(e) => e.stopPropagation()}><button className="modal-close icon-btn" aria-label="Close dialog" onClick={onClose} disabled={confirmDisabled}><X size={17}/></button><h3 id="confirm-modal-title">{title}</h3><p>{message}</p><div className="modal-actions"><button className="btn btn-secondary" onClick={onClose} disabled={confirmDisabled}>{cancelLabel}</button><button className={danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={onConfirm} disabled={confirmDisabled}>{confirmLabel}</button></div></div></div>;
}
