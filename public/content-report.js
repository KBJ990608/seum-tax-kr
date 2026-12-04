'use strict';
const form = document.querySelector('#report-form');
const message = document.querySelector('#result');
const category = document.querySelector('#category');
const reportText = document.querySelector('#body');
const labels = {chat: 'AI 컨설팅', tax: '세액 계산', research: '판례·쟁점', other: '기타'};
let requestId = crypto.randomUUID();
form.addEventListener('input', () => { requestId = crypto.randomUUID(); });

async function request(path, options) {
  const response = await fetch(path, {credentials: 'same-origin', ...options});
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error?.message || '요청을 처리하지 못했습니다.');
  return payload;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!reportText.value.trim()) { reportText.focus(); return; }
  const payload = {category: category.value, text: reportText.value.trim(), request_id: requestId};
  const submitButton = form.querySelector('button');
  submitButton.disabled = category.disabled = reportText.disabled = true;
  message.textContent = '신고 접수 중입니다.';
  try {
    const post = {method: 'POST', headers: {'Content-Type': 'application/json'}};
    await request('/api/session', {...post, body: '{}'});
    await request('/api/content-reports', {...post, body: JSON.stringify(payload)});
    form.hidden = true;
    message.textContent = '신고를 접수했습니다. 세움 운영자가 확인합니다.';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submitButton.disabled = category.disabled = reportText.disabled = false;
  }
});

if (!document.documentElement.hasAttribute('data-play-customer') && new URLSearchParams(location.search).get('review') === '1') {
  document.querySelector('#submit-report').hidden = true;
  document.querySelector('#review').hidden = false;
  const list = document.querySelector('#items');
  const status = document.querySelector('#review-status');
  const more = document.querySelector('#more');
  let before;
  async function loadReports() {
    more.disabled = true;
    try {
      const response = await request('/api/expert/content-reports' + (before ? '?before=' + before : ''));
      for (const item of response.reports) {
        const article = document.createElement('article');
        const title = document.createElement('h2');
        title.textContent = (labels[item.category] || '기타') + ' · ' + new Date(item.created_at).toLocaleString('ko-KR');
        const body = document.createElement('p');
        body.textContent = item.text;
        article.append(title, body);
        list.append(article);
      }
      before = response.next;
      more.hidden = !before;
      status.textContent = list.children.length ? '표시한 신고 ' + list.children.length + '건' : '접수된 신고가 없습니다.';
    } catch (error) { status.textContent = error.message; }
    finally { more.disabled = false; }
  }
  more.addEventListener('click', loadReports);
  loadReports();
}
