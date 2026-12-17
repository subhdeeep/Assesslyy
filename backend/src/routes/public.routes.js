import express from 'express';
import { query } from '../config/db.js';
const router=express.Router();
router.get('/content',async(req,res,next)=>{try{
  const settings=await query('SELECT setting_key, setting_value FROM platform_settings');
  const features=await query('SELECT * FROM platform_features WHERE is_active=1 ORDER BY display_order,id');
  const workflows=await query('SELECT * FROM platform_workflows WHERE is_active=1 ORDER BY display_order,id');
  const social=await query('SELECT platform,label,url FROM social_links WHERE is_active=1 ORDER BY display_order,id');
  const get=(key, fallback)=>{const row=settings.find(x=>x.setting_key===key);if(!row)return fallback;try{return JSON.parse(row.setting_value)}catch{return row.setting_value}};
  res.json({hero:get('hero',{eyebrow:'AI-powered assessment platform',title:'Create, assess, and learn in one workspace.',description:'Built for teachers and students with flexible assessments, AI assistance, and clear results.'}),benefits:get('benefits',[]),featuresTitle:get('features_title','Everything needed to run assessments well.'),featuresDescription:get('features_description','Keep assessment creation, delivery, evaluation, and results in one place.'),features,workflows:workflows.map(w=>({...w,steps:typeof w.steps_json==='string'?JSON.parse(w.steps_json):w.steps_json})),social});
}catch(e){next(e)}});
export default router;
