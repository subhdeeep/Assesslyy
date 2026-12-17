import { ArrowRight, BarChart3, BrainCircuit, CheckCircle2, ClipboardList, FileText, ShieldCheck, Users, WandSparkles } from 'lucide-react';
import PublicLayout from '../components/PublicLayout';
import { navigate } from '../utils/router';

const iconMap = { WandSparkles, ClipboardList, Users, BarChart3, FileText, ShieldCheck, BrainCircuit };

export default function LandingPage({ content, theme, setTheme }) {
  const features = content?.features || [];
  const workflows = content?.workflows || [];
  return <PublicLayout theme={theme} setTheme={setTheme} social={content?.social||[]}>
    <main>
      <section className="hero-section simple-hero"><div className="hero-copy"><div className="eyebrow">{content?.hero?.eyebrow || 'AI-powered assessment platform'}</div><h1>{content?.hero?.title || 'Create, assess, and learn in one workspace.'}</h1><p className="hero-subtitle">{content?.hero?.description || 'Built for teachers and students with flexible assessments, AI assistance, and clear results.'}</p><div className="hero-actions"><button className="btn btn-primary btn-lg" onClick={() => navigate('/signup')}>Create account <ArrowRight size={18}/></button><button className="btn btn-secondary btn-lg" onClick={() => navigate('/signin')}>Sign in</button></div></div><div className="hero-benefits glass-panel"><div className="benefit-head"><div className="feature-icon"><BrainCircuit size={21}/></div><div><strong>One platform, two workflows</strong><span>Teacher-led assessment with a clean student experience.</span></div></div>{(content?.benefits || []).map((b) => <div className="benefit-row" key={b.title}><CheckCircle2 size={17}/><span><strong>{b.title}</strong>{b.description}</span></div>)}</div></section>
      <section id="features" className="feature-grid-section"><div className="section-heading"><div className="eyebrow">Benefits</div><h2>{content?.featuresTitle || 'Everything needed to run assessments well.'}</h2><p>{content?.featuresDescription || 'Keep assessment creation, delivery, evaluation, and results in one place.'}</p></div><div className="feature-grid">{features.map((item) => { const Icon = iconMap[item.icon] || CheckCircle2; return <div className="glass-panel feature-card" key={item.title}><div className="feature-icon"><Icon size={20}/></div><h3>{item.title}</h3><p>{item.description}</p></div>; })}</div></section>
      <section id="workflows" className="workflow-section"><WorkflowCard data={workflows.find(x => x.role === 'teacher')} role="Teacher"/><WorkflowCard data={workflows.find(x => x.role === 'student')} role="Student"/></section>
    </main>
  </PublicLayout>;
}
function WorkflowCard({ data, role }) { return <div className="workflow-panel glass-panel"><div className="section-heading left"><div className="eyebrow">{role} workflow</div><h2>{data?.title || `How ${role.toLowerCase()}s use Assessly`}</h2><p>{data?.description || ''}</p></div><div className="workflow-list">{(data?.steps || []).map((step, i) => <div className="workflow-step" key={`${role}-${i}`}><div className="step-number">0{i + 1}</div><div><strong>{step}</strong><span>{role === 'Teacher' ? 'Teacher controlled' : 'Student focused'}</span></div>{i < (data?.steps?.length || 0) - 1 && <ArrowRight size={16}/>}</div>)}</div></div>; }
