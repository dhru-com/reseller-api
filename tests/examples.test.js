// Local fake API only: these tests cannot reach a workspace or create paid orders.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const run = promisify(execFile);
const root = path.resolve(__dirname, '..');
const capability = { version:1, mode:'polling', path:'order_query', lookup:'order_uuid', max_items:1000, max_body_bytes:262144, max_response_bytes:8388608, unavailable_state:'unavailable' };

test('PHP and Node examples choose optional feedback workflows and read safely', async (t) => {
    let state = {};
    const server = http.createServer(async (req, res) => {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString();
        state.calls.push({ method:req.method, path:req.url, headers:req.headers, body });
        const send = (data, status=200) => { res.writeHead(status, { 'Content-Type':'application/json', ...(status===429 ? {'Retry-After':'60'} : {}) }); res.end(JSON.stringify(data)); };
        if (req.url === '/api/reseller/v1/account') return send({ status:'success', code:200, data:{ capabilities:state.cap ? {order_status:capability} : {} } });
        if (req.url === '/api/reseller/v1/order' && req.method === 'POST') return send({ status:'success', code:200, data:[[{order_uuid:'Mock-order-1'}]] });
        if (state.rate) return send({ status:'error', code:429, reason_code:'STATUS_RATE_LIMITED' },429);
        if (state.invalidJson) { res.writeHead(503); res.end('not json'); return; }
        if (req.url.startsWith('/api/reseller/v1/order?')) return send({status:'success',code:200,data:{status:'success',replay:'plain fixture',quantity:1}});
        if (req.url === '/api/reseller/v1/order_query') return send({status:'success',code:200,data:{schema:1,lookup:'order_uuid',client_id:340,items:{'Mock-order-1':{state:'found',status:'success',replay:'plain fixture'},'missing-order':{state:'unavailable',order_uuid:'missing-order'}}}});
        send({status:'error',code:404},404);
    });
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    const base=`http://127.0.0.1:${server.address().port}/api/reseller/v1`;
    const envBase={...process.env,DHRU_RESELLER_BASE_URL:base,DHRU_RESELLER_TOKEN:'fixture-token',DHRU_PRODUCT_ID:'123',DHRU_REFERENCE_ID:'merchant-order-1001',DHRU_ORDER_FIELDS_JSON:'{"IMEI":"490154203237518"}',DHRU_QUANTITY:'',DHRU_FEEDBACK_URL:'',DHRU_FEEDBACK_MODE:'',DHRU_STATUS_POLLING_READY:'1',DHRU_ORDER_UUID:'Mock-order-1',DHRU_RESELLER_TIMEOUT_SECONDS:'2'};
    try {
        for (const lang of ['php','nodejs']) {
            const command=lang==='php' ? (process.env.PHP_BIN||'php') : process.execPath;
            const file=(name)=>path.join(root,'examples',lang,'examples',`${name}.${lang==='php'?'php':'js'}`);
            const invoke=async(name,override={},scenario={})=>{
                state={calls:[],cap:true,...scenario};
                try { const out=await run(command,[file(name)],{env:{...envBase,...override},timeout:8000}); return {...out,code:0,calls:state.calls}; }
                catch(e) { return {stdout:e.stdout||'',stderr:e.stderr||'',code:e.code,calls:state.calls}; }
            };
            await t.test(`${lang}: omitted URL defaults to capability-gated polling without an override header`,async()=>{
                const r=await invoke('place-new-order'); assert.equal(r.code,0); assert.equal(r.calls.length,2);
                const paid=r.calls[1]; assert.equal(paid.path,'/api/reseller/v1/order'); assert.equal(paid.headers['x-dhru-feedback-mode'],undefined); assert.equal(JSON.parse(paid.body)[0].fields[0].feedback_url,undefined);
            });
            await t.test(`${lang}: absent capability prevents paid no-URL request`,async()=>{
                const r=await invoke('place-new-order',{}, {cap:false}); assert.notEqual(r.code,0); assert.equal(r.calls.filter(x=>x.method==='POST').length,0);
            });
            await t.test(`${lang}: URL keeps default callbacks working on hosts without polling`,async()=>{
                const r=await invoke('place-new-order',{DHRU_FEEDBACK_URL:'https://merchant.example/callback'}, {cap:false}); assert.equal(r.code,0); assert.equal(r.calls.length,1); assert.equal(r.calls[0].headers['x-dhru-feedback-mode'],undefined); assert.equal(JSON.parse(r.calls[0].body)[0].fields[0].feedback_url,'https://merchant.example/callback');
            });
            await t.test(`${lang}: callback override needs a URL before any request`,async()=>{
                const r=await invoke('place-new-order',{DHRU_FEEDBACK_MODE:'callback'}); assert.notEqual(r.code,0); assert.equal(r.calls.length,0);
            });
            await t.test(`${lang}: explicit polling is negotiated and sent as optional override`,async()=>{
                const r=await invoke('place-new-order',{DHRU_FEEDBACK_MODE:'polling',DHRU_FEEDBACK_URL:'https://merchant.example/callback'}); assert.equal(r.code,0); assert.equal(r.calls.at(-1).headers['x-dhru-feedback-mode'],'polling');
            });
            await t.test(`${lang}: one status ID retains compatible GET`,async()=>{
                const r=await invoke('get-order-details'); assert.equal(r.code,0); assert.equal(r.calls.length,1); assert.equal(r.calls.at(-1).method,'GET'); assert.match(r.calls.at(-1).path,/\/order\?order_uuid=Mock-order-1$/);
            });
            await t.test(`${lang}: multiple status IDs use read-only POST bulk query`,async()=>{
                const r=await invoke('get-order-details',{DHRU_ORDER_UUID:'Mock-order-1,missing-order'}); assert.equal(r.code,0); assert.equal(r.calls.length,1); const read=r.calls.at(-1); assert.equal(read.path,'/api/reseller/v1/order_query'); assert.deepEqual(JSON.parse(read.body),{schema:1,lookup:'order_uuid',ids:['Mock-order-1','missing-order']}); assert.match(r.stdout,/unavailable/); assert.equal(r.calls.filter(x=>x.path==='/api/reseller/v1/order').length,0);
            });
            await t.test(`${lang}: unconfirmed polling config makes no account or status request`,async()=>{
                const r=await invoke('get-order-details',{DHRU_STATUS_POLLING_READY:'0'}); assert.notEqual(r.code,0); assert.equal(r.calls.length,0);
            });
            await t.test(`${lang}: 429 exposes Retry-After without retry or repurchase`,async()=>{
                const r=await invoke('get-order-details',{}, {rate:true}); assert.notEqual(r.code,0); assert.match(r.stdout,/Retry-After: 60/); assert.equal(r.calls.length,1);
            });
            await t.test(`${lang}: failed read POST is not labelled an unknown paid outcome`,async()=>{
                const r=await invoke('get-order-details',{DHRU_ORDER_UUID:'Mock-order-1,missing-order'}, {invalidJson:true}); assert.notEqual(r.code,0); assert.doesNotMatch(r.stderr,/outcome is unknown|verify the order before retrying/); assert.equal(r.calls.length,1);
            });
            await t.test(`${lang}: >1000 IDs rejected locally`,async()=>{
                const r=await invoke('get-order-details',{DHRU_ORDER_UUID:Array.from({length:1001},(_,i)=>`Mock-${i}`).join(',')}); assert.notEqual(r.code,0); assert.equal(r.calls.length,0);
            });
        }
    } finally { server.close(); await once(server,'close'); }
});

test('Postman paid-request safeguards and optional feedback agree with examples',()=>{
    const collection=JSON.parse(fs.readFileSync(path.join(root,'postman/Dhru_Fusion_Pro_Reseller_API.postman_collection.json')));
    const place=collection.item.find(x=>x.name.startsWith('Place order'));
    const script=place.event.find(x=>x.listen==='prerequest').script.exec.join('\n');
    function evaluate(override={}) {
        const values={base_url:'https://workspace.example/api/reseller/v1',confirm_paid_order:'YES',product_id:'123',reference_id:'merchant-1001',feedback_url:'',feedback_mode:'',quantity:'',order_fields_json:'{}',status_polling_ready:'YES',status_capability_base:'https://workspace.example/api/reseller/v1',...override}; const locals={}; const headers={}; let skipped=false;
        const pm={collectionVariables:{get:k=>values[k],set:(k,v)=>values[k]=v},variables:{set:(k,v)=>locals[k]=v,replaceIn:()=>values.base_url},request:{headers:{remove:k=>delete headers[k],upsert:({key,value})=>headers[key]=value}},execution:{skipRequest:()=>skipped=true}};
        vm.runInNewContext(script,{pm,console:{error:()=>{}},Number,JSON,Set}); return {values,locals,headers,skipped};
    }
    let r=evaluate(); assert.equal(r.skipped,false); assert.equal(r.values.confirm_paid_order,'NO'); assert.equal(r.values.reference_id,''); assert.equal(JSON.parse(r.locals.order_payload)[0].fields[0].feedback_url,undefined); assert.deepEqual(r.headers,{});
    r=evaluate({status_polling_ready:'NO'}); assert.equal(r.skipped,true); assert.equal(r.values.confirm_paid_order,'NO');
    r=evaluate({feedback_url:'https://merchant.example/callback',status_polling_ready:'NO'}); assert.equal(r.skipped,false);
    r=evaluate({feedback_mode:'callback'}); assert.equal(r.skipped,true);
    r=evaluate({feedback_mode:'polling',feedback_url:'https://merchant.example/callback'}); assert.equal(r.headers['X-Dhru-Feedback-Mode'],'polling');
    r=evaluate({confirm_paid_order:'NO'}); assert.equal(r.skipped,true);
    for(const item of collection.item)for(const e of item.event||[])new vm.Script(e.script.exec.join('\n'));
});
