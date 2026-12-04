import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';
import {localDB} from '../scripts/db-local.mjs';

const origin = 'https://seum.example';
const cookie = 'seum_session=' + 'a'.repeat(64);
const report = {category:'chat', text:'예시 답변의 근거가 잘못됐습니다.', request_id:crypto.randomUUID()};

function call(env, path, method = 'GET', data, headers = {}) {
  return worker.fetch(new Request(origin + path, {
    method,
    headers: {Origin: origin, Cookie: cookie, 'Content-Type':'application/json', ...headers},
    body: data ? JSON.stringify(data) : undefined,
  }), env);
}

test('신고는 같은 세션의 재시도에 한 번만 저장되며 허가된 운영자가 읽을 수 있다', async () => {
  const env = {DB:localDB(), EXPERT_EMAILS:'reviewer@example.com'};
  try {
    assert.equal((await call(env, '/api/content-reports','POST',report)).status, 201);
    assert.equal((await call(env, '/api/content-reports','POST',report)).status, 200);
    assert.equal((await call(env, '/api/content-reports','POST',{...report,text:'다른 내용'})).status, 409);
    assert.equal((await call(env, '/api/expert/content-reports')).status, 401);
    const headers = {'oai-authenticated-user-id':'reviewer', 'oai-authenticated-user-email':'reviewer@example.com'};
    const inbox = await call(env, '/api/expert/content-reports','GET',null,headers);
    assert.equal(inbox.status, 200);
    const data = await inbox.json();
    assert.equal(data.reports.length,1);
    assert.equal(data.reports[0].text,report.text);
    assert.equal(data.next,null);
    assert.ok(!Object.hasOwn(data.reports[0],'actor'));
    assert.equal((await call(env,'/api/expert/content-reports?before=-1','GET',null,headers)).status,400);
  } finally { env.DB.close(); }
});

test('교차 출처, 세션 누락, 잘못된 분류, 과도한 신고 본문을 거부한다', async () => {
  const env = {DB:localDB()};
  try {
    const path='/api/content-reports';
    assert.equal((await call(env,path,'POST',report,{Origin:'https://example.org'})).status,403);
    assert.equal((await call(env,path,'POST',report,{Cookie:''})).status,401);
    assert.equal((await call(env,path,'POST',{...report,category:'unknown'})).status,400);
    assert.equal((await call(env,path,'POST',{...report,text:' '.repeat(2)})).status,400);
    assert.equal((await call(env,path,'POST',{...report,text:'길'.repeat(1001)})).status,400);
  } finally { env.DB.close(); }
});

test('개인정보처리방침과 앱 내 신고 페이지에 비로그인으로 접근한다', async () => {
  const home = await (await call({},'/')).text();
  assert.ok(home.includes('정부기관을 대표하지 않는 민간 세무 서비스'));
  assert.ok(home.includes('https://taxlaw.nts.go.kr/'));
  for (const path of ['/privacy.html','/content-report.html']) {
    assert.ok(home.includes('href="' + path + '"'));
    const response=await call({},path);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^text\/html/);
  }
});

test('도메인 연결 파일은 공개 JSON으로 올바른 배포 패키지와 SHA-256 지문을 제공한다', async () => {
  const response = await call({}, '/.well-known/assetlinks.json', 'GET', null, {Cookie: ''});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  const [statement] = await response.json();
  assert.deepEqual(statement.relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(statement.target.namespace, 'android_app');
  assert.equal(statement.target.package_name, 'kr.seumtax.app');
  assert.ok(statement.target.sha256_cert_fingerprints.length);
  for (const digest of statement.target.sha256_cert_fingerprints) {
    assert.match(digest, /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  }
});

test('Play 고객 경로에서는 운영자 링크를 제외하고 정책과 신고 왕복 경로를 유지한다', async () => {
  for (const path of ['/', '/privacy.html', '/content-report.html']) {
    const response = await call({}, path + '?client=play');
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('data-play-customer'));
    assert.ok(!page.includes('href="/expert"'));
    assert.ok(!page.includes('href="?review=1"'));
    if (path === '/') {
      assert.ok(page.includes('href="/privacy.html?client=play"'));
      assert.ok(page.includes('href="/content-report.html?client=play"'));
    } else {
      assert.ok(page.includes('href="/?client=play"'));
    }
  }
  const external = await call({}, '/expert?client=play');
  assert.equal(external.status, 302);
  assert.equal(external.headers.get('Location'), origin + '/?client=play');
  const web = await (await call({}, '/')).text();
  assert.ok(web.includes('href="/expert"'));
  assert.equal((await call({}, '/expert')).status, 200);
});
