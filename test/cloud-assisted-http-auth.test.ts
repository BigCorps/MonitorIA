import test from 'node:test';
import assert from 'node:assert/strict';
import { principal } from '../src/cloud-assisted/http';

test('gateway checks current MFA before returning any privileged principal; failures deny closed', async () => {
  let confirmed = true, policy: unknown = true, policyError: unknown = null, loggedIn = true;
  const calls: string[] = [];
  const db = {
    auth: { getUser: async () => ({data:{user:loggedIn?{id:'user',email:'cloud-operator@example.org',email_confirmed_at:confirmed?'2026-01-01':null}:null},error:null}) },
    rpc: async (name: string) => { calls.push(name); return {data:policy,error:policyError}; },
  };
  const factory = async () => db as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof principal>[1]>>>;
  const original = process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS;
  process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS='cloud-operator@example.org';
  try {
    const allow = await principal(true, factory); assert.ok(allow.user); assert.deepEqual(calls,['current_session_meets_mfa_policy']);
    for (policy of [false,null,'true']) assert.equal((await principal(false,factory)).response?.status,403);
    policy=true;policyError={message:'offline'};assert.equal((await principal(true,factory)).response?.status,503);
    policyError=null;confirmed=false;assert.equal((await principal(true,factory)).response?.status,403);
    loggedIn=false;const count=calls.length;assert.equal((await principal(false,factory)).response?.status,401);assert.equal(calls.length,count);
  } finally {
    if(original===undefined) delete process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS;else process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS=original;
  }
});

test('all cloud HTTP handlers return 404 with default OFF flags before auth or database access',async()=>{
 const customer=await import('../app/api/onboarding/cloud-assisted/route');
 const admin=await import('../app/api/admin/cloud-assisted/route');
 const operator=await import('../app/api/admin/cloud-assisted/[requestId]/route');
 const keys=['MONITORIA_ONBOARDING_DUAL_ROUTE','MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED','MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED'];
 const saved=keys.map(key=>process.env[key]);keys.forEach(key=>delete process.env[key]);
 try {
  const request=()=>new Request('https://monitoria.cam/api/onboarding/cloud-assisted',{method:'POST',headers:{origin:'https://other.example'},body:'{}'});
  const responses=[await customer.GET(),await customer.POST(request()),await admin.GET(),await operator.POST(request(),{params:Promise.resolve({requestId:'00000000-0000-4000-8000-000000000001'})})];
  for(const response of responses){assert.equal(response.status,404);assert.equal((await response.json()).error,'assisted_service_disabled');}
 }finally{keys.forEach((key,n)=>{if(saved[n]===undefined)delete process.env[key];else process.env[key]=saved[n];});}
});
