import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {retrieve,generate,validateAnswer} from '../worker/core.mjs';
import {retrieveKnowledge,rankEvidence} from '../worker/research.mjs';
import {sourceDetail} from '../worker/nts.mjs';
import {localDB} from '../scripts/db-local.mjs';
const response=value=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const answer={summary:'합성 검토 초안',findings:[{text:'실제 법적 결론이 아닌 검증용 문장입니다.',source_ids:['S1']}],missing_facts:[],conflicts:[],confidence:'high',needs_expert:false,review_reasons:[]};
const text='합성 검증용 본문입니다. 실제 세무 판단이나 법적 결론을 의미하지 않습니다. '.repeat(4);
const match=id=>({file_id:id,score:.9,content:[{type:'text',text}]});
const emptySearch={searchResultVO:{collectionList:['statute','precedent','question'].map(nameEn=>({nameEn,totalCount:0,resultList:[]}))}};
async function fixture(docs=[]){const env={DB:localDB(),OPENAI_API_KEY:'synthetic-test-only',__officialDiagnostic:()=>{}};await env.DB.prepare("INSERT INTO settings VALUES ('vector_store_id','synthetic-store')").run();for(const d of docs)await env.DB.prepare('INSERT INTO documents (id,title,kind,url,body,effective_from,effective_to,digest,file_id,status,verified_by,verified_at,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(d.id,d.title||'합성 법령',d.kind||'law',d.url||'https://www.law.go.kr/synthetic/'+d.id,text,d.effective_from??'2026-01-01',d.effective_to??null,'synthetic-digest',d.id,'active','synthetic-reviewer','2026-11-02T00:00:00Z',d.notes||'').run();return env;}
function syntheticUpstream(env,{issue='inherit-prior-gift',files=[],ranked=null}={}){env.__fetch=async(url,options)=>{if(url.endsWith('/search'))return Response.json({data:files.map(match)});const p=JSON.parse(options.body);return p.text.format.name==='research_plan'?response({issue_ids:[issue]}):response({source_ids:ranked||JSON.parse(p.input).evidence.map(e=>e.id),coverage_gaps:[]});};}
function official(data){return async(url,options)=>{const action=new URLSearchParams(options.body).get('actionId');return Response.json({status:'SUCCESS',data:{[action]:typeof data==='function'?data(action):data}});};}

test('stored source caveats survive snippet retrieval and override a high-confidence no-review answer',async()=>{
 const corpus=JSON.parse(fs.readFileSync('data/corpus.json','utf8')),doc=corpus.find(d=>d.title.includes('제97조의2'));
 const env=await fixture([{...doc,id:'law'}]);let modelInput;
 env.__fetch=async(url,options)=>url.endsWith('/search')?Response.json({data:[match('law')]}):(modelInput=JSON.parse(JSON.parse(options.body).input),response(answer));
 const evidence=await retrieve(env,'합성 질문','2026-11-02');assert.deepEqual(evidence[0].verification_notes,[doc.notes]);
 const result=await generate(env,'합성 질문',[],'2026-11-02',evidence);assert(modelInput.evidence[0].verification_notes.includes(doc.notes));assert.equal(result.answer.needs_expert,true);assert(result.answer.review_reasons.some(r=>r.includes(doc.notes)));env.DB.close();
});
test('live law transition caveat and full date context reach ranking and deterministic review',async()=>{
 const item={source_id:'law',kind:'law',title:'합성법',law_title:'합성법',version_id:'1',basis_id:'2',article_id:'0001005',effective_from:'2026-01-01',url:'https://taxlaw.nts.go.kr/st/USESTA002M.do?ntstBscId=2'};
 const doc=await sourceDetail({__officialFetch:official({txaStttHsryDVOList:[{ntstTextUqno:'0001005',ntstBrkdId:'1',ntstBscId:'2',ntstTextCntn:text}]})},item);
 const evidence=[{...doc,id:'S1',excerpt:doc.body,effective_to:'2026-12-31'}];let rankedInput;
 await rankEvidence({OPENAI_API_KEY:'synthetic-only',__fetch:async(url,options)=>{rankedInput=JSON.parse(JSON.parse(options.body).input);return response({source_ids:['S1'],coverage_gaps:[]});}},'합성 질문',[],evidence,'2026-11-02');
 assert.equal(rankedInput.transaction_date,'2026-11-02');assert.equal(rankedInput.evidence[0].effective_to,'2026-12-31');assert.deepEqual(rankedInput.evidence[0].verification_notes,doc.verification_notes);
 const result=validateAnswer(answer,evidence,'2026-11-02');assert.equal(result.needs_expert,true);assert(result.review_reasons.some(r=>r.includes('부칙·적용례·경과규정')));
});
test('uncited dated law cannot hide the cited law missing or incompatible date scope',()=>{
 const other={id:'S2',kind:'law',effective_from:'2026-01-01'};
 for(const dates of [{effective_from:null},{effective_from:'2027-01-01'},{effective_from:'2025-01-01',effective_to:'2025-12-31'}]){const result=validateAnswer(answer,[{id:'S1',kind:'law',...dates},other],'2026-11-02');assert.equal(result.needs_expert,true);assert(result.review_reasons.some(r=>r.includes('인용 법령')));}
 assert.equal(validateAnswer(answer,[{id:'S1',kind:'law',effective_from:'2026-01-01'}],'2026-11-02').needs_expert,false);
});
test('foundational lookup failure survives successful empty search and model silence',async()=>{
 const env=await fixture([{id:'indexed'}]);env.SEUM_LIVE_RESEARCH='true';syntheticUpstream(env,{issue:'inherit-deduction',files:['indexed']});let blocked=0;
 env.__officialFetch=async(url,options)=>{const action=new URLSearchParams(options.body).get('actionId');if(action==='ASISTA005PR01'){blocked++;return Response.json({}, {status:403});}return Response.json({status:'SUCCESS',data:{[action]:emptySearch}});};
 const result=await retrieveKnowledge(env,'합성 상속공제 질문',[],'2026-11-02');assert.equal(blocked,2);assert.equal(result.evidence.length,1);assert(result.warnings.some(r=>r.includes('핵심 법령')));assert.deepEqual(result.research.failed_source_lookups.map(f=>f.stage),['foundational','foundational']);assert(result.research.failed_source_lookups.every(f=>f.code==='OFFICIAL_SOURCE_HTTP_403'));env.DB.close();
});
test('unresolved linked law is recorded as missing coverage rather than verified article',async()=>{
 const env=await fixture();env.SEUM_LIVE_RESEARCH='true';syntheticUpstream(env);
 env.__officialFetch=async(url,options)=>{const form=new URLSearchParams(options.body),action=form.get('actionId'),p=JSON.parse(form.get('paramData'));let data;
 if(action==='ASEISA001MR01')data=p.collection==='statute'?emptySearch:{searchResultVO:{collectionList:[{nameEn:'question',totalCount:1,resultList:[{DOC_ID:'100000000000000001',TTL:'합성 해석',NTST_DCM_DSCM_CNTN:'합성1',NTST_DCM_CL_CD:'01'}]}]}};
 else data={dcmDVO:{ntstDcmId:'100000000000000001',ntstDcmDscmCntn:'합성1',ntstDcmCntn:text},dcmRltnStttList:[{ntstTextNm:'민법 제1000조'}]};
 return Response.json({status:'SUCCESS',data:{[action]:data}});};
 const result=await retrieveKnowledge(env,'합성 질문',[],'2026-11-02');assert.equal(result.evidence.length,1);assert(result.warnings.some(r=>r.includes('연결된 일부 법령')));assert(result.research.failed_source_lookups.some(f=>f.stage==='linked'&&f.code==='SOURCE_NOT_FOUND'));env.DB.close();
});
test('prior-evidence freshness rejects invalid, future and expired timestamps without inventing legal end dates',async()=>{
 const env=await fixture();env.SEUM_LIVE_RESEARCH='true';syntheticUpstream(env);env.__officialFetch=official(emptySearch);
 const stamps=['not-a-date','2099-01-01T00:00:00Z','2000-01-01T00:00:00Z',new Date(Date.now()-1000).toISOString()];
 const prior=stamps.map((verified_at,i)=>({id:'P'+i,title:'합성 이전 근거',kind:'law',effective_from:'2026-01-01',effective_to:null,url:'https://www.law.go.kr/synthetic/'+i,verified_at,excerpt:text}));
 const result=await retrieveKnowledge(env,'합성 질문',[],'2026-11-02',prior);assert.equal(result.evidence.length,1);assert.equal(result.evidence[0].verified_at,stamps[3]);assert.equal(result.evidence[0].effective_to,null);env.DB.close();
});
test('version date filtering remains inclusive and does not silently expand article applicability',async()=>{
 const env=await fixture([{id:'law',effective_from:'2026-07-01',effective_to:'2026-12-31'}]);env.__fetch=async()=>Response.json({data:[match('law')]});
 for(const [date,count] of [['2026-06-30',0],['2026-07-01',1],['2026-12-31',1],['2027-01-01',0]])assert.equal((await retrieve(env,'합성 질문',date)).length,count);env.DB.close();
});
test('corpus bodies retain verified digests and distinguish version dates from article application',()=>{
 const corpus=JSON.parse(fs.readFileSync('data/corpus.json','utf8'));assert.equal(corpus.length,5);
 for(const doc of corpus){assert.equal(createHash('sha256').update(doc.body).digest('hex'),doc.digest);if(doc.kind==='law'){const parts=doc.effective_from.split('-').map(Number);assert(doc.body.includes(`[시행 ${parts[0]}. ${parts[1]}. ${parts[2]}.]`));}else assert(doc.body.includes(doc.case_number));}
 const rollover=corpus.find(d=>d.title.includes('제97조의2'));assert.equal(rollover.effective_from,'2026-07-01');assert(rollover.notes.includes('2026-01-01'));assert(rollover.notes.includes('양도일'));assert(rollover.notes.includes('부칙 제1조·제7조'));
 assert(fs.readFileSync('public/research-ui.js','utf8').includes('수집 법령 버전 시행일'));
});
