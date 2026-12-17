import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { query } from '../config/db.js';
import { tokenFor } from '../utils/security.js';
import { auth } from '../middleware/auth.js';
import { authRegistrationService } from '../services/auth-registration.service.js';
import { requestPasswordReset } from '../services/password-reset.service.js';
import { createRateLimiter } from '../utils/rate-limit.js';

const router = express.Router();
const signinRateLimit = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 12,
  maxEntries: 10_000,
  message: 'Too many sign-in attempts. Please wait a few minutes.'
});
const signupRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, maxEntries: 10_000, message: 'Too many registration attempts. Please wait before trying again.' });
const verifyEmailRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, maxEntries: 10_000, message: 'Too many verification attempts. Please wait before trying again.' });
const resendVerificationRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, maxEntries: 10_000, message: 'Too many verification code requests. Please wait before trying again.' });
const forgotPasswordRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, maxEntries: 10_000, message: 'Too many password reset requests. Please wait before trying again.' });
const resetPasswordRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, maxEntries: 10_000, message: 'Too many password reset attempts. Please wait before trying again.' });
const CAPTCHA_TTL_MS = 3 * 60 * 1000;

function signCaptcha(a,b,answer) {
  const createdAt = Date.now();
  const encoded = Buffer.from(`${a}.${b}.${createdAt}`).toString('base64url');
  const secret = process.env.JWT_SECRET;
  const signature = crypto.createHmac('sha256', secret).update(`${encoded}.${answer}`).digest('base64url');
  return `${encoded}.${signature}`;
}

function verifyCaptcha(token, answer) {
  try {
    if (!token || !answer) return false;
    const [encoded,signature] = String(token).split('.'); if (!encoded || !signature) return false;
    const [a,b,createdRaw] = Buffer.from(encoded,'base64url').toString('utf8').split('.');
    const created = Number(createdRaw);
    if (!a || !b || !Number.isFinite(created) || Date.now()-created > CAPTCHA_TTL_MS) return false;
    const expected = crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${encoded}.${String(answer).trim()}`).digest('base64url');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch { return false; }
}

router.get('/captcha',(req,res)=>{const a=crypto.randomInt(2,13),b=crypto.randomInt(2,13);res.json({question:`${a} + ${b}`,token:signCaptcha(a,b,a+b)})});

router.post('/signup',signupRateLimit,async(req,res,next)=>{try{
  const {fullName,email,password,role='student'}=req.body;
  if(!fullName||!email||!password||!['teacher','student'].includes(role))return res.status(400).json({message:'Full name, email, password, and role are required'});
  if(password.length<8)return res.status(400).json({message:'Password must be at least 8 characters'});
  const result=await authRegistrationService.signup({fullName,email,password,role});
  res.status(result.status).json(result.body);
}catch(e){next(e)}});

router.post('/verify-email',verifyEmailRateLimit,async(req,res,next)=>{try{
  const result=await authRegistrationService.verifyEmail({email:req.body.email,code:req.body.code});
  res.json(result);
}catch(e){next(e)}});

router.post('/resend-verification',resendVerificationRateLimit,async(req,res,next)=>{try{
  res.json(await authRegistrationService.resendVerification({email:req.body.email}));
}catch(e){next(e)}});

router.post('/signin',signinRateLimit,async(req,res,next)=>{try{
  const {email,password,captchaToken,captchaAnswer}=req.body;
  if(!verifyCaptcha(captchaToken,captchaAnswer))return res.status(400).json({message:'Captcha answer is incorrect or expired. Refresh the captcha and try again.'});
  const rows=await query('SELECT id,role,email,password_hash,status,email_verified,session_version FROM users WHERE email=? LIMIT 1',[String(email||'').toLowerCase().trim()]);
  if(!rows[0]||!(await bcrypt.compare(password||'',rows[0].password_hash)))return res.status(401).json({message:'Invalid email or password'});
  if(!rows[0].email_verified)return res.status(403).json({message:'Please verify your email before signing in.'});
  if(rows[0].status!=='active')return res.status(403).json({message:'Account is not active'});
  const p=rows[0].role==='teacher'?'teacher_profiles':'student_profiles'; const profile=await query(`SELECT full_name FROM ${p} WHERE user_id=?`,[rows[0].id]);
  const user={id:rows[0].id,role:rows[0].role,email:rows[0].email,full_name:profile[0]?.full_name||rows[0].email,session_version:rows[0].session_version};
  res.json({token:tokenFor(user),user});
}catch(e){next(e)}});

router.post('/forgot-password',forgotPasswordRateLimit,async(req,res,next)=>{try{
  const result=await requestPasswordReset({email:req.body.email,queryFn:query,issueOtpFn:authRegistrationService.issueOtp});
  res.json(result);
}catch(e){next(e)}});

router.post('/reset-password',resetPasswordRateLimit,async(req,res,next)=>{try{
  const email=String(req.body.email||'').toLowerCase().trim(), code=String(req.body.code||'').trim(), password=String(req.body.password||'');
  if(password.length<8)return res.status(400).json({message:'Password must be at least 8 characters'});
  if(!(await authRegistrationService.resetPassword({email,code,password})))return res.status(400).json({message:'Invalid or expired reset code.'});
  res.json({ok:true});
}catch(e){next(e)}});

router.get('/me',auth,async(req,res,next)=>{try{const p=req.user.role==='teacher'?'teacher_profiles':'student_profiles';const profile=await query(`SELECT * FROM ${p} WHERE user_id=? LIMIT 1`,[req.user.id]);res.json({user:{...req.user,email_verified:Boolean(req.user.email_verified),full_name:profile[0]?.full_name||req.user.email}})}catch(e){next(e)}});

export default router;
