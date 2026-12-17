import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Edit3, GraduationCap, LogOut } from 'lucide-react';
import { navigate } from '../utils/router';
export default function ProfileMenu({ user, onLogout }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useEffect(()=>{
    const onPointerDown=(event)=>{ if(wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false); };
    const onKeyDown=(event)=>{ if(event.key==='Escape') setOpen(false); };
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('keydown',onKeyDown);
    return()=>{document.removeEventListener('pointerdown',onPointerDown);document.removeEventListener('keydown',onKeyDown);};
  },[]);
  const label = user?.full_name || user?.fullName || user?.name || 'Account';
  const initials = label.split(' ').map(x => x[0]).slice(0,2).join('').toUpperCase();
  return <div className="profile-menu-wrap" ref={wrapRef}>
    <button className="profile-pill" onClick={() => setOpen(!open)}><span className="avatar small">{initials || 'A'}</span><span><strong>{label}</strong><small>{user?.role === 'teacher' ? 'Teacher' : 'Student'}</small></span><ChevronDown size={15}/></button>
    {open && <div className="profile-dropdown glass-panel">
      <button onClick={() => { setOpen(false); navigate('/profile'); }}><Edit3 size={16}/> Edit profile</button>
      <button onClick={() => { setOpen(false); navigate('/classes'); }}><GraduationCap size={16}/> Go to courses</button>
      <button className="danger-menu" onClick={() => { setOpen(false); onLogout(); }}><LogOut size={16}/> Log out</button>
    </div>}
  </div>;
}
