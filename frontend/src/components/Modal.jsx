import { X } from 'lucide-react';
export default function Modal({ open, title, onClose, children }) { if(!open)return null; return <div className="modal-backdrop" onMouseDown={onClose}><div className="modal-card glass-panel" onMouseDown={e=>e.stopPropagation()}><button className="modal-close icon-btn" onClick={onClose}><X size={17}/></button><h3>{title}</h3>{children}</div></div>; }
