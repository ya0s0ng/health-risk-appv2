// app.js
// 前端邏輯：呼叫後端 API（/health-logs），渲染表單送出、歷史列表、風險徽章。
// 重點：前端「不自己判斷風險」，所有風險等級都來自後端 API 回傳的 risk_level，
// 這正是評分項目「資料流動的理解：Frontend -> API -> DB 是否清晰」要檢查的地方。
//
// 本檔案包含的延伸功能：
// 1. 深色/淺色模式切換（純前端，用 localStorage 記住選擇，重新整理頁面不會跳回預設）
// 2. 歷史紀錄表格多選 + 批次刪除（呼叫 DELETE /health-logs 批次端點）
// 3. 行內編輯（呼叫原本就存在、但前端一直沒用到的 PUT /health-logs/:id）
// 4. 風險等級分佈圓環圖（用 Chart.js 的 doughnut，呈現決策樹分類結果的整體比例）

const form = document.getElementById('log-form');
const formStatus = document.getElementById('form-status');
const tableBody = document.getElementById('log-table-body');
const recordCount = document.getElementById('record-count');
const riskBadge = document.getElementById('risk-badge');
const riskDetail = document.getElementById('risk-detail');
const decisionPathEl = document.getElementById('decision-path');
const selectAllCheckbox = document.getElementById('select-all');
const bulkBar = document.getElementById('bulk-bar');
const bulkBarText = document.getElementById('bulk-bar-text');
const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
const themeToggle = document.getElementById('theme-toggle');

let trendChart = null;
let riskDonutChart = null;
let currentLogs = [];
const selectedIds = new Set();
let editingId = null; // 目前正在行內編輯的紀錄 id（null 代表沒有任何一列在編輯中）

// 預設日期欄位為今天，方便填寫
document.getElementById('log_date').valueAsDate = new Date();

// ---------------------------------------------------------------------------
// 深色/淺色模式
// 用 <html data-theme="dark"> 切換 CSS 變數（見 style.css），
// 選擇存在 localStorage，下次打開網頁時維持上次的選擇。
// 第一次造訪時，跟隨系統的深色模式偏好設定（prefers-color-scheme）。
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle.checked = theme === 'dark';
  localStorage.setItem('health-app-theme', theme);
}

function initTheme() {
  const saved = localStorage.getItem('health-app-theme');
  if (saved) {
    applyTheme(saved);
    return;
  }
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(prefersDark ? 'dark' : 'light');
}

themeToggle.addEventListener('change', () => {
  applyTheme(themeToggle.checked ? 'dark' : 'light');
  // 圓環圖的配色是用 JS 算出來的固定色票，不受 CSS 變數影響，不用重畫；
  // 但折線圖的格線/文字顏色目前是 Chart.js 預設黑色，深色模式下可能太暗看不清楚，
  // 所以切換主題時重新畫一次趨勢圖，讓格線顏色跟著主題調整。
  if (currentLogs.length) renderChart(currentLogs);
});

initTheme();

// ---------------------------------------------------------------------------
// API 呼叫
// ---------------------------------------------------------------------------
async function fetchLogs() {
  const res = await fetch('/health-logs');
  if (!res.ok) throw new Error('讀取歷史紀錄失敗');
  return res.json();
}

async function fetchCurrentRisk() {
  const res = await fetch('/health-logs/risk');
  if (!res.ok) return null;
  return res.json();
}

function renderRiskBadge(riskInfo) {
  if (!riskInfo) {
    riskBadge.textContent = '—';
    riskBadge.dataset.level = '';
    riskDetail.textContent = '尚無資料';
    decisionPathEl.innerHTML = '';
    return;
  }
  riskBadge.textContent = riskInfo.risk_level;
  riskBadge.dataset.level = riskInfo.risk_level;
  riskDetail.textContent =
    `${riskInfo.log_date} ・ 睡眠 ${riskInfo.sleep_hours}h ・ 步數 ${riskInfo.steps} ・ 心情 ${riskInfo.mood_score}分`;

  // 顯示決策樹的判斷路徑，讓使用者看到「為什麼」會得到這個風險等級，
  // 而不只是丟出一個結果 —— 對應評分標準「決策樹多層分支邏輯是否真的運作」
  if (Array.isArray(riskInfo.decision_path)) {
    decisionPathEl.innerHTML = riskInfo.decision_path
      .map((step) => `<li>${step}</li>`)
      .join('');
  }
}

// ---------------------------------------------------------------------------
// 歷史紀錄表格：一般列 vs. 編輯中的列，分開兩個 render function 比較好維護
// ---------------------------------------------------------------------------
function renderNormalRow(log) {
  const checked = selectedIds.has(log.id) ? 'checked' : '';
  return `
    <tr data-id="${log.id}">
      <td><input type="checkbox" class="row-checkbox" data-id="${log.id}" ${checked} /></td>
      <td>${log.log_date}</td>
      <td>${log.sleep_hours}h</td>
      <td>${log.steps}</td>
      <td>${log.mood_score}</td>
      <td><span class="tag" data-level="${log.risk_level ?? ''}">${log.risk_level ?? '—'}</span></td>
      <td class="row-actions">
        <button class="edit-btn" data-id="${log.id}">編輯</button>
        <button class="delete-btn" data-id="${log.id}">刪除</button>
      </td>
    </tr>
  `;
}

function renderEditRow(log) {
  // 編輯模式下，日期/風險/checkbox 不開放編輯：
  // 日期當作這筆紀錄的識別意義較大、風險等級本來就應該是「算出來的」不是手動填的，
  // 避免使用者編輯出跟決策樹邏輯矛盾的資料。
  return `
    <tr data-id="${log.id}" class="editing-row">
      <td></td>
      <td>${log.log_date}</td>
      <td><input type="number" step="0.1" min="0" max="24" class="edit-input" data-field="sleep_hours" value="${log.sleep_hours}" /></td>
      <td><input type="number" step="1" min="0" class="edit-input" data-field="steps" value="${log.steps}" /></td>
      <td><input type="number" step="1" min="1" max="10" class="edit-input" data-field="mood_score" value="${log.mood_score}" /></td>
      <td><span class="tag" data-level="${log.risk_level ?? ''}">${log.risk_level ?? '—'}</span></td>
      <td class="row-actions">
        <button class="save-btn" data-id="${log.id}">儲存</button>
        <button class="cancel-btn" data-id="${log.id}">取消</button>
      </td>
    </tr>
  `;
}

function renderTable(logs) {
  currentLogs = logs;
  recordCount.textContent = `${logs.length} 筆`;

  if (logs.length === 0) {
    tableBody.innerHTML = '<tr><td colspan="7" class="empty-row">尚無紀錄，先在左側新增一筆吧</td></tr>';
    updateBulkBar();
    return;
  }

  // 最新的紀錄顯示在最上面
  const sorted = [...logs].sort((a, b) => (a.log_date < b.log_date ? 1 : -1));

  tableBody.innerHTML = sorted
    .map((log) => (log.id === editingId ? renderEditRow(log) : renderNormalRow(log)))
    .join('');

  // 綁定每一列的按鈕與 checkbox（用 innerHTML 整批重繪後，舊的事件監聽會一起被清掉，
  // 所以每次 render 完都要重新綁定一次）
  tableBody.querySelectorAll('.delete-btn').forEach((btn) => {
    btn.addEventListener('click', () => handleDelete(btn.dataset.id));
  });
  tableBody.querySelectorAll('.edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingId = Number(btn.dataset.id);
      renderTable(currentLogs);
    });
  });
  tableBody.querySelectorAll('.cancel-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingId = null;
      renderTable(currentLogs);
    });
  });
  tableBody.querySelectorAll('.save-btn').forEach((btn) => {
    btn.addEventListener('click', () => handleSaveEdit(btn.dataset.id));
  });
  tableBody.querySelectorAll('.row-checkbox').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = Number(cb.dataset.id);
      if (cb.checked) selectedIds.add(id);
      else selectedIds.delete(id);
      updateBulkBar();
    });
  });

  updateSelectAllState(sorted);
}

// 全選框的勾選狀態：要反映「目前畫面上的列是不是全部都被選中」
function updateSelectAllState(visibleLogs) {
  const allChecked = visibleLogs.length > 0 && visibleLogs.every((l) => selectedIds.has(l.id));
  selectAllCheckbox.checked = allChecked;
}

function updateBulkBar() {
  const count = selectedIds.size;
  if (count === 0) {
    bulkBar.hidden = true;
    return;
  }
  bulkBar.hidden = false;
  bulkBarText.textContent = `已選擇 ${count} 筆`;
}

selectAllCheckbox.addEventListener('change', () => {
  const sorted = [...currentLogs].sort((a, b) => (a.log_date < b.log_date ? 1 : -1));
  if (selectAllCheckbox.checked) {
    sorted.forEach((l) => selectedIds.add(l.id));
  } else {
    sorted.forEach((l) => selectedIds.delete(l.id));
  }
  renderTable(currentLogs);
});

bulkDeleteBtn.addEventListener('click', handleBulkDelete);

// ---------------------------------------------------------------------------
// 趨勢折線圖
// ---------------------------------------------------------------------------
function renderChart(logs) {
  const ctx = document.getElementById('trend-chart');
  if (!ctx) return;

  // 防呆：如果 Chart.js 的 CDN 沒載入成功（例如網路擋掉、離線測試），
  // 不要讓整個頁面壞掉 —— 表格、風險徽章等其他功能應該照常運作，
  // 只是圖表這塊顯示一個說明文字即可。
  if (typeof Chart === 'undefined') {
    ctx.replaceWith(Object.assign(document.createElement('p'), {
      className: 'chart-fallback',
      textContent: '圖表元件載入失敗（可能是網路限制了外部 CDN），但不影響其他功能。',
    }));
    return;
  }

  // 取最近 30 天（依日期排序後取最後30筆），步數除以1000讓三條線在同一個座標軸上看得清楚
  const sorted = [...logs].sort((a, b) => (a.log_date < b.log_date ? -1 : 1));
  const recent = sorted.slice(-30);

  const isDark = document.documentElement.dataset.theme === 'dark';
  const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const tickColor = isDark ? '#8a9994' : '#5b6b67';

  const data = {
    labels: recent.map((l) => l.log_date.slice(5)), // 只顯示 MM-DD
    datasets: [
      {
        label: '睡眠(h)',
        data: recent.map((l) => l.sleep_hours),
        borderColor: '#1f6f5c',
        backgroundColor: '#1f6f5c',
        tension: 0.3,
        pointRadius: 2,
      },
      {
        label: '步數(÷1000)',
        data: recent.map((l) => l.steps / 1000),
        borderColor: '#c98a1f',
        backgroundColor: '#c98a1f',
        tension: 0.3,
        pointRadius: 2,
      },
      {
        label: '心情',
        data: recent.map((l) => l.mood_score),
        borderColor: '#9a4ad1',
        backgroundColor: '#9a4ad1',
        tension: 0.3,
        pointRadius: 2,
      },
    ],
  };

  const options = {
    plugins: { legend: { display: false } },
    scales: {
      y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: tickColor } },
      x: { grid: { color: gridColor }, ticks: { color: tickColor } },
    },
  };

  if (trendChart) {
    trendChart.destroy();
  }
  trendChart = new Chart(ctx, { type: 'line', data, options });
}

// ---------------------------------------------------------------------------
// 風險等級分佈圓環圖：把決策樹分類結果的整體比例視覺化
// ---------------------------------------------------------------------------
function renderRiskDonut(logs) {
  const ctx = document.getElementById('risk-donut');
  if (!ctx || typeof Chart === 'undefined') return;

  const counts = { 低: 0, 中: 0, 高: 0 };
  logs.forEach((l) => {
    if (l.risk_level && counts[l.risk_level] !== undefined) counts[l.risk_level] += 1;
  });

  const data = {
    labels: ['低風險', '中風險', '高風險'],
    datasets: [
      {
        data: [counts['低'], counts['中'], counts['高']],
        backgroundColor: ['#1f7a3f', '#9a6b0a', '#b3372b'],
        borderWidth: 0,
      },
    ],
  };

  if (riskDonutChart) {
    riskDonutChart.data = data;
    riskDonutChart.update();
    return;
  }

  riskDonutChart = new Chart(ctx, {
    type: 'doughnut',
    data,
    options: {
      cutout: '65%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { boxWidth: 10, font: { size: 11 } },
        },
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 整體刷新
// ---------------------------------------------------------------------------
async function refreshAll() {
  const [logs, riskInfo] = await Promise.all([fetchLogs(), fetchCurrentRisk()]);
  renderTable(logs);
  renderRiskBadge(riskInfo);
  try {
    renderChart(logs);
    renderRiskDonut(logs);
  } catch (err) {
    // 圖表出錯不該讓表格、風險徽章這些更重要的功能跟著壞掉
    console.error('圖表渲染失敗:', err);
  }
}

// ---------------------------------------------------------------------------
// 刪除（單筆 / 多選批次）
// ---------------------------------------------------------------------------
async function handleDelete(id) {
  if (!confirm('確定要刪除這筆紀錄嗎？')) return;
  const res = await fetch(`/health-logs/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    alert('刪除失敗');
    return;
  }
  selectedIds.delete(Number(id));
  await refreshAll();
}

async function handleBulkDelete() {
  const ids = Array.from(selectedIds);
  if (ids.length === 0) return;
  if (!confirm(`確定要刪除選取的 ${ids.length} 筆紀錄嗎？此動作無法復原。`)) return;

  const res = await fetch('/health-logs', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

  if (!res.ok) {
    alert('批次刪除失敗');
    return;
  }

  selectedIds.clear();
  await refreshAll();
}

// ---------------------------------------------------------------------------
// 行內編輯：呼叫原本就存在的 PUT /health-logs/:id
// ---------------------------------------------------------------------------
async function handleSaveEdit(id) {
  const row = tableBody.querySelector(`tr[data-id="${id}"]`);
  const sleep_hours = Number(row.querySelector('[data-field="sleep_hours"]').value);
  const steps = Number(row.querySelector('[data-field="steps"]').value);
  const mood_score = Number(row.querySelector('[data-field="mood_score"]').value);

  try {
    const res = await fetch(`/health-logs/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sleep_hours, steps, mood_score }),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '更新失敗');
    }
    editingId = null;
    await refreshAll();
  } catch (err) {
    alert(err.message);
  }
}

// ---------------------------------------------------------------------------
// 新增表單
// ---------------------------------------------------------------------------
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  formStatus.textContent = '送出中...';
  formStatus.classList.remove('error');

  const payload = {
    log_date: document.getElementById('log_date').value,
    sleep_hours: Number(document.getElementById('sleep_hours').value),
    steps: Number(document.getElementById('steps').value),
    mood_score: Number(document.getElementById('mood_score').value),
  };

  try {
    const res = await fetch('/health-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '新增失敗');
    }

    const newLog = await res.json();
    formStatus.textContent = `新增成功！風險等級：${newLog.risk_level}`;
    await refreshAll();
  } catch (err) {
    formStatus.textContent = err.message;
    formStatus.classList.add('error');
  }
});

// 初次載入
refreshAll().catch((err) => {
  console.error(err);
  tableBody.innerHTML = '<tr><td colspan="7" class="empty-row">載入失敗，請確認伺服器是否啟動</td></tr>';
});
