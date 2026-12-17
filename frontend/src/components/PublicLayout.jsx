import { Instagram, Linkedin, MessageSquare, Github } from 'lucide-react';
import { navigate } from '../utils/router';
import Brand from './Brand';
import ThemeToggle from './ThemeToggle';
import InstallAppButton from './InstallAppButton';

export default function PublicLayout({ children, theme, setTheme, showAuth = true, social = [], showFooter = true }) {
  return <div className="public-shell">
    <nav className="top-nav landing-nav">
      <button className="brand-button" onClick={() => navigate('/')}><Brand /></button>
      <div className="nav-links"><button onClick={() => document.getElementById('features')?.scrollIntoView({ behavior: 'smooth' })}>Features</button><button onClick={() => document.getElementById('workflows')?.scrollIntoView({ behavior: 'smooth' })}>How it works</button></div>
      <div className="nav-actions"><InstallAppButton/><ThemeToggle theme={theme} setTheme={setTheme}/>{showAuth && <><button className="btn btn-ghost" onClick={() => navigate('/signin')}>Sign in</button><button className="btn btn-primary" onClick={() => navigate('/signup')}>Sign up</button></>}</div>
    </nav>
    {children}
    {showFooter && <footer className="footer public-footer">
      <Brand />
      <div className="footer-links">{social.map(item=>{const I=item.platform==='instagram'?Instagram:item.platform==='github'?Github:item.platform==='linkedin'?Linkedin:MessageSquare;return <a key={item.platform} href={item.url} target={item.url.startsWith('http')?'_blank':undefined} rel={item.url.startsWith('http')?'noreferrer':undefined}><I size={15}/> {item.label}</a>})}</div>
    </footer>}
  </div>;
}
