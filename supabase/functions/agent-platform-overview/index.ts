import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const url=Deno.env.get("SUPABASE_URL")??"",anonKey=Deno.env.get("SUPABASE_ANON_KEY")??"",serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
const db=createClient(url,serviceKey,{auth:{persistSession:false}});
const allowedOrigins=new Set(["https://radar-ai-v2.hostless.app","https://radar-ai-v2-app-development.up.railway.app"]);
const headersFor=(origin:string|null)=>({"Access-Control-Allow-Origin":origin&&allowedOrigins.has(origin)?origin:"null","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin","Content-Type":"application/json"});
const reply=(body:unknown,status=200,origin:string|null=null)=>new Response(JSON.stringify(body),{status,headers:headersFor(origin)});
Deno.serve(async(req:Request)=>{const origin=req.headers.get("Origin");if(req.method==="OPTIONS")return new Response("ok",{headers:headersFor(origin)});if(req.method!=="POST")return reply({ok:false,message:"POST required"},405,origin);if(origin&&!allowedOrigins.has(origin))return reply({ok:false,message:"Origin not allowed"},403,origin);if(!url||!anonKey||!serviceKey)return reply({ok:false,message:"Server not configured"},503,origin);const auth=req.headers.get("Authorization")??"";if(!auth.startsWith("Bearer "))return reply({ok:false,message:"Authentication required"},401,origin);const userClient=createClient(url,anonKey,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});const {data:userData,error:authError}=await userClient.auth.getUser();if(authError||!userData.user)return reply({ok:false,message:"Invalid session"},401,origin);const [{data:overview,error:overviewError},{data:audit,error:auditError}]=await Promise.all([
 db.rpc("nexus_owner_scoped_platform_overview",{p_owner_subject:userData.user.id}),
 db.rpc("nexus_owner_audit_feed",{p_owner_subject:userData.user.id,p_limit:50})
]);
if(overviewError){const forbidden=overviewError.code==="42501";return reply({ok:false,message:forbidden?"Akses Agent Platform ditolak untuk sesi ini.":"Runtime overview belum tersedia."},forbidden?403:503,origin);}
if(auditError||!audit||audit.scope!=="OWNER_ONLY"||audit.data_boundary!=="OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_PLATFORM_AGGREGATES")
 return reply({ok:false,message:"Audit/monitoring snapshot belum dapat diverifikasi."},503,origin);
return reply({...overview,events:audit.events??[],audit_tasks:audit.tasks??[],worker_activity:audit.worker_activity??null},200,origin);});
