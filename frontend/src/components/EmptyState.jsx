import { FileText } from 'lucide-react';
export default function EmptyState({ title, text, action }) { return <div className="glass-panel empty-state"><div className="empty-icon"><FileText size={24}/></div><strong>{title}</strong><span>{text}</span>{action}</div>; }
