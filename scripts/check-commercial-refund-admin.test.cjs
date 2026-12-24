const fs=require('fs'),vm=require('vm'),ts=require(process.cwd()+'/node_modules/typescript');
const code=ts.transpileModule(fs.readFileSync('supabase/functions/admin-fulfillment-action/index.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id='11111111-1111-4111-8111-111111111111';
async function run(email,action,refunds=[]){let handler;const calls=[];const context={exports:{},require:n=>({ '../_shared/autoFulfillment.ts':{isAutoFulfillmentEnabled:()=>false}, '../_shared/manualRefundReconciliation.ts':{} }[n]||{}),Deno:{serve:h=>handler=h,env:{get:k=>({SUPABASE_URL:'http://mock.local',SUPABASE_SERVICE_ROLE_KEY:'service',FULFILLMENT_ADMIN_SECRET:'secret',FULFILLMENT_ADMIN_EMAILS:'admin@example.com'}[k])}},fetch:async(url,opts)=>{calls.push({url,method:opts?.method??'GET'});if(url.endsWith('/auth/v1/user'))return Response.json({id,email});if(url.includes('/commercial_refund_requests'))return Response.json(url.includes('status=eq.pending')?[{id,status:'pending',requested_cents:100,refunded_before_cents:0,commercial_credit_fundings:{commercial_funding_refunds:[]}}]:refunds.map((amount,index)=>({
  id: `synthetic-${index}`,
  status:'approved',
  requested_cents:2500,
  refunded_before_cents:1000,
  commercial_credit_fundings:{
    commercial_funding_refunds:[
      {amount_cents:1000},
      {amount_cents:amount}
    ]
  }
})));if(url.includes('/commercial_decide_refund_request'))return Response.json({id,status:'approved'});if(url.includes('/fulfillment_action_logs'))return new Response(null,{status:201});throw Error('unexpected fetch')},Response,Request,console,URLSearchParams,TextEncoder,crypto:globalThis.crypto,JSON,Object,Number,String,Array,Math,RegExp,AbortSignal};vm.runInNewContext(code,context);const response=await handler(new Request('http://local',{method:'POST',headers:{Authorization:'Bearer token'},body:JSON.stringify({action,request_id:id,decision:'approved',decision_note:'Reviewed evidence'})}));return {status:response.status,body:await response.json(),calls}}
(async()=>{const denied=await run('other@example.com','commercial_refund_decide');const approved=await run('admin@example.com','commercial_refund_decide');const queue=await run('admin@example.com','commercial_refund_queue');if(denied.status!==403||denied.calls.length!==1)throw Error('non-admin decision access');if(approved.status!==200||approved.calls.filter(x=>x.url.includes('/commercial_decide_refund_request')).length!==1||approved.calls.filter(x=>x.url.includes('/fulfillment_action_logs')).length!==1)throw Error('approval handler');if(queue.status!==200||queue.body.requests.length!==1)throw Error('queue handler');console.log('admin denial, audited decision, pending queue: passed');

const cases = [
  [0,2500,'not_reconciled'],
  [500,2000,'partially_reconciled'],
  [2500,0,'reconciled']
];

const reporting = await run(
  'admin@example.com',
  'commercial_refund_queue',
  cases.map(c=>c[0])
);

if(reporting.status!==200)
  throw Error('reporting queue failed');

if(reporting.body.requests.length!==4)
  throw Error('reporting queue count mismatch');

for(const [index,expected] of cases.entries()){
  const [refunded,remaining,status]=expected;
  const row=reporting.body.requests[index+1];

  if(
    row.refunded_cents!==refunded ||
    row.remaining_cents!==remaining ||
    row.reconciliation_status!==status
  ) throw Error('incorrect refund reporting: '+status);

  console.log('PASS: '+status+
    ' refunded='+refunded+
    ' remaining='+remaining);
}})().catch(e=>{console.error(e);process.exitCode=1});
