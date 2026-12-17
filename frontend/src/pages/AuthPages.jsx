import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Eye, EyeOff, RefreshCw, UserRound, MailCheck, KeyRound } from 'lucide-react';
import PublicLayout from '../components/PublicLayout';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { navigate } from '../utils/router';
import useAuthNavigationGuard from '../utils/useAuthNavigationGuard';

const otpDeliveryNotice = delivery => delivery === 'email'
  ? 'Verification email sent. Check your inbox.'
  : delivery === 'development_console'
    ? 'Development-console delivery: OTP printed in the backend terminal; no email was sent.'
    : 'No verification email is available for this account.';

export function SignInPage({ theme, setTheme, onToast }) {
  const { signIn } = useAuth();
  const [form,setForm]=useState({email:'',password:'',captchaToken:'',captchaAnswer:''});
  const [captcha,setCaptcha]=useState(null),[show,setShow]=useState(false),[loading,setLoading]=useState(false),[captchaLoading,setCaptchaLoading]=useState(true),[error,setError]=useState('');
  const [forgot,setForgot]=useState(false),[forgotEmail,setForgotEmail]=useState(''),[reset,setReset]=useState({code:'',password:''}),[resetSent,setResetSent]=useState(false);
  const navigationGuard=useAuthNavigationGuard(Boolean(form.email.trim()||form.password||form.captchaAnswer||forgotEmail.trim()||reset.code||reset.password),{passwordReset:forgot});
  const loadCaptcha=async()=>{setCaptchaLoading(true);try{const data=await api.get('/auth/captcha');setCaptcha(data);setForm(f=>({...f,captchaToken:data.token,captchaAnswer:''}))}catch(e){setError(e.message)}finally{setCaptchaLoading(false)}};
  useEffect(()=>{loadCaptcha()},[]);
  const submit=async e=>{e.preventDefault();setLoading(true);setError('');try{await signIn(form);navigationGuard.clear();const pending=sessionStorage.getItem('assesslyPendingJoin');if(pending){navigate(pending)}else navigate('/dashboard')}catch(err){setError(err.message);onToast(err.message);await loadCaptcha()}finally{setLoading(false)}};
  const sendReset=async()=>{try{const result=await api.post('/auth/forgot-password',{email:forgotEmail});setResetSent(true);onToast(result.message||'If an account exists, password reset instructions can be sent.')}catch(e){onToast(e.message)}};
  const resetPassword=async()=>{try{await api.post('/auth/reset-password',{email:forgotEmail,...reset});navigationGuard.clear();setForgot(false);setForgotEmail('');setResetSent(false);setReset({code:'',password:''});onToast('Password reset. You can sign in now.')}catch(e){onToast(e.message)}};
  return <PublicLayout theme={theme} setTheme={setTheme} showFooter={false}><AuthShell title={forgot?'Reset your password':'Welcome back'} text={forgot?'Get a reset code and choose a new password.':''}>{forgot?<div className="auth-form"><label>Email<input className="input" type="email" value={forgotEmail} onChange={e=>setForgotEmail(e.target.value)} required/></label>{!resetSent?<button className="btn btn-primary btn-lg wide" onClick={sendReset}>Send reset code <MailCheck size={16}/></button>:<><label>Reset code<input className="input" inputMode="numeric" maxLength="4" value={reset.code} onChange={e=>setReset({...reset,code:e.target.value.replace(/\D/g,'')})}/></label><label>New password<input className="input" type="password" minLength="8" value={reset.password} onChange={e=>setReset({...reset,password:e.target.value})}/></label><button className="btn btn-primary btn-lg wide" onClick={resetPassword}>Reset password <KeyRound size={16}/></button></>}<p className="auth-switch"><button type="button" onClick={()=>setForgot(false)}>Back to sign in</button></p></div>:<form className="auth-form" onSubmit={submit}><label>Email<input className="input" type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} required /></label><label>Password<div className="password-wrap"><input className="input" type={show?'text':'password'} value={form.password} onChange={e=>setForm({...form,password:e.target.value})} required/><button type="button" onClick={()=>setShow(!show)}>{show?<EyeOff size={16}/>:<Eye size={16}/>}</button></div></label><div className="captcha-box"><div className="captcha-question"><span>Quick security check</span><strong>{captchaLoading?'...':`${captcha?.question} = ?`}</strong></div><button type="button" className="icon-btn" title="Refresh captcha" onClick={loadCaptcha} disabled={captchaLoading}><RefreshCw size={16}/></button></div><label>Captcha answer<input className="input" inputMode="numeric" value={form.captchaAnswer} onChange={e=>setForm({...form,captchaAnswer:e.target.value.replace(/\D/g,'')})} required /></label>{error&&<div className="form-error">{error}</div>}<button className="btn btn-primary btn-lg wide" disabled={loading||captchaLoading}>{loading?'Signing in...':<>Sign in <ArrowRight size={17}/></>}</button><p className="auth-switch"><button type="button" onClick={()=>{setForgotEmail(form.email);setForgot(true)}}>Forgot password?</button></p><p className="auth-switch">New here? <button type="button" onClick={()=>navigate('/signup')}>Create an account</button></p></form>}</AuthShell>{navigationGuard.confirmation}</PublicLayout>;
}

export function SignUpPage({ theme,setTheme,onToast }) {
  const { signUp, completeVerification }=useAuth();
  const defaultRole=useRef(sessionStorage.getItem('assesslyPendingJoin')?'student':'teacher').current;
  const [form,setForm]=useState(()=>({fullName:'',email:'',password:'',role:defaultRole})),[show,setShow]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const [verifyMode,setVerifyMode]=useState(false),[code,setCode]=useState('');
  const [resendSeconds,setResendSeconds]=useState(0),[expirySeconds,setExpirySeconds]=useState(0),[deliveryMode,setDeliveryMode]=useState('email');
  const navigationGuard=useAuthNavigationGuard(verifyMode?Boolean(code):Boolean(form.fullName.trim()||form.email.trim()||form.password||form.role!==defaultRole),{otpPending:verifyMode});
  useEffect(()=>{
    if(resendSeconds<=0) return;
    const timer=setInterval(()=>setResendSeconds(v=>Math.max(0,v-1)),1000);
    return()=>clearInterval(timer);
  },[resendSeconds]);
  useEffect(()=>{
    if(expirySeconds<=0) return;
    const timer=setInterval(()=>setExpirySeconds(v=>Math.max(0,v-1)),1000);
    return()=>clearInterval(timer);
  },[expirySeconds]);
  const enterVerification=(data)=>{setVerifyMode(true);setCode('');setResendSeconds(Number(data.resendAfterSeconds||60));setExpirySeconds(Number(data.expiresAfterSeconds||600));setDeliveryMode(data.delivery||'none');setError('');onToast(otpDeliveryNotice(data.delivery))};
  const submit=async e=>{e.preventDefault();setLoading(true);setError('');try{const data=await signUp(form);navigationGuard.clear();if(data.verificationRequired)enterVerification(data)}catch(err){if(err?.data?.verificationRequired){navigationGuard.clear();enterVerification(err.data)}else{setError(err.message);onToast(err.message)}}finally{setLoading(false)}};
  const verify=async e=>{e.preventDefault();setLoading(true);try{await completeVerification({email:form.email,code});navigationGuard.clear();const pending=sessionStorage.getItem('assesslyPendingJoin');if(pending){navigate(pending)}else navigate('/dashboard')}catch(err){setError(err.message);onToast(err.message)}finally{setLoading(false)}};
  const resend=async()=>{
    if(resendSeconds>0 || loading) return;
    setLoading(true); setError('');
    try{
      const data=await api.post('/auth/resend-verification',{email:form.email});
      setResendSeconds(Number(data.resendAfterSeconds||60));
      setExpirySeconds(Number(data.expiresAfterSeconds||600));
      setDeliveryMode(data.delivery||'none');
      onToast(data.delivery==='none'?data.message:otpDeliveryNotice(data.delivery));
    }catch(e){
      if(e.retryAfterSeconds) setResendSeconds(e.retryAfterSeconds);
      setError(e.message);
      onToast(e.message);
    }finally{setLoading(false)}
  };
  return <PublicLayout theme={theme} setTheme={setTheme} showFooter={false}><AuthShell title={verifyMode?'Verify your email':'Create your account'} text={verifyMode?`Enter the 4-digit PIN sent to ${form.email}.`:''}>{verifyMode?<form className="auth-form" onSubmit={verify}>{deliveryMode==='development_console'&&<div className="form-note">Development-console delivery: the OTP is in the backend terminal. No email was sent.</div>}<label>4-digit PIN<input className="input" inputMode="numeric" maxLength="4" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,''))} required autoFocus/></label>{error&&<div className="form-error">{error}</div>}<button className="btn btn-primary btn-lg wide" disabled={loading||expirySeconds<=0}>{loading?'Verifying...':expirySeconds<=0?'PIN expired — request a new code':<>Verify PIN and continue <ArrowRight size={17}/></>}</button><button type="button" className="btn btn-secondary wide" onClick={resend} disabled={loading||resendSeconds>0}>{resendSeconds>0?`Resend code in ${resendSeconds}s`:'Resend code'}</button></form>:<form className="auth-form" onSubmit={submit}><label>Full name<input className="input" value={form.fullName} onChange={e=>setForm({...form,fullName:e.target.value})} required/></label><label>Email<input className="input" type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} required/></label><label>Password<div className="password-wrap"><input className="input" type={show?'text':'password'} minLength="8" value={form.password} onChange={e=>setForm({...form,password:e.target.value})} required/><button type="button" onClick={()=>setShow(!show)}>{show?<EyeOff size={16}/>:<Eye size={16}/>}</button></div></label><div className="role-picker"><button type="button" className={`role-option ${form.role==='teacher'?'active':''}`} onClick={()=>setForm({...form,role:'teacher'})}><UserRound size={17}/><span><strong>Teacher</strong><small>Create classes and assessments</small></span></button><button type="button" className={`role-option ${form.role==='student'?'active':''}`} onClick={()=>setForm({...form,role:'student'})}><UserRound size={17}/><span><strong>Student</strong><small>Join classes and complete work</small></span></button></div>{error&&<div className="form-error">{error}</div>}<button className="btn btn-primary btn-lg wide" disabled={loading}>{loading?'Creating...':<>Create account <ArrowRight size={17}/></>}</button><p className="auth-switch">Already have an account? <button type="button" onClick={()=>navigate('/signin')}>Sign in</button></p></form>}</AuthShell>{navigationGuard.confirmation}</PublicLayout>;
}
function AuthShell({title,text,children}){return <main className="auth-page"><div className="auth-card glass-panel"><div className="auth-brand"><UserRound size={20}/></div><div className="section-heading centered small"><h1>{title}</h1>{text&&<p>{text}</p>}</div>{children}</div></main>}
