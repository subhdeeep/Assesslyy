import { Moon, Sun } from 'lucide-react';
export default function ThemeToggle({ theme, setTheme }) {
  return <button className="icon-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title="Toggle theme">{theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}</button>;
}
