/**
 * BOSS直聘候选人标注 - 弹窗逻辑
 */

// ==================== 默认配置 ====================
const DEFAULT_CONFIG = {
  targetUniversities: [
    '清华大学', '北京大学', '复旦大学', '上海交通大学',
    '浙江大学', '中国科学技术大学', '南京大学', '哈尔滨工业大学',
    '西安交通大学', '武汉大学', '华中科技大学', '中山大学',
    '同济大学', '北京航空航天大学', '中国人民大学',
  ],
  highlightColor: '#e8f5e9',
  borderColor: '#4caf50',
  badgeText: '目标院校',
  enabled: true,
  requireAllDegrees: true,
  requireGraduation: false,
  graduationKeywords: [],
};

let currentConfig = { ...DEFAULT_CONFIG };

// ==================== DOM 元素 ====================
const enableToggle = document.getElementById('enableToggle');
const statusText = document.getElementById('statusText');
const matchCount = document.getElementById('matchCount');
const uniList = document.getElementById('uniList');
const emptyHint = document.getElementById('emptyHint');
const newUniInput = document.getElementById('newUniInput');
const addBtn = document.getElementById('addBtn');
const importBtn = document.getElementById('importBtn');
const exportBtn = document.getElementById('exportBtn');
const fileInput = document.getElementById('fileInput');
const highlightColor = document.getElementById('highlightColor');
const borderColor = document.getElementById('borderColor');
const badgeText = document.getElementById('badgeText');
const applyStyleBtn = document.getElementById('applyStyleBtn');
const resetBtn = document.getElementById('resetBtn');
const diagnoseBtn = document.getElementById('diagnoseBtn');
const diagnoseResult = document.getElementById('diagnoseResult');
const gradToggle = document.getElementById('gradToggle');
const gradInput = document.getElementById('gradInput');
const gradApplyBtn = document.getElementById('gradApplyBtn');
const allDegreeToggle = document.getElementById('allDegreeToggle');

// ==================== 初始化 ====================
async function init() {
  try {
    await loadConfig();
    renderAll();
  } catch (e) {
    console.warn('[BOSS标注] 初始化失败', e);
  }
}

async function loadConfig() {
  try {
    const result = await chrome.storage.sync.get('bossMarkerConfig');
    if (result.bossMarkerConfig) {
      currentConfig = { ...DEFAULT_CONFIG, ...result.bossMarkerConfig };
      // 旧版本留下的配置项，已被 requireAllDegrees 取代
      if ('requireBothDegrees' in currentConfig) {
        delete currentConfig.requireBothDegrees;
        await chrome.storage.sync.set({ bossMarkerConfig: currentConfig });
      }
    }
  } catch (e) {
    console.warn('[BOSS标注] 加载配置失败', e);
  }
}

async function saveConfig() {
  try {
    await chrome.storage.sync.set({ bossMarkerConfig: currentConfig });
  } catch (e) {
    console.warn('[BOSS标注] 保存配置失败', e);
  }
}

// ==================== 渲染 ====================
function renderAll() {
  renderToggle();
  renderStatus();
  renderUniList();
  renderStyles();
  renderGradFilter();
  renderAllDegree();
}

function renderToggle() {
  enableToggle.checked = currentConfig.enabled;
}

function renderStatus() {
  statusText.textContent = currentConfig.enabled ? '已启用' : '已禁用';
  statusText.className = `status-text ${currentConfig.enabled ? 'enabled' : 'disabled'}`;
  matchCount.textContent = `${currentConfig.targetUniversities.length} 所院校`;
}

function renderUniList() {
  uniList.innerHTML = '';
  if (currentConfig.targetUniversities.length === 0) {
    emptyHint.style.display = 'block';
    uniList.style.display = 'none';
  } else {
    emptyHint.style.display = 'none';
    uniList.style.display = 'block';
    currentConfig.targetUniversities.forEach((uni, index) => {
      const li = document.createElement('li');
      li.innerHTML = `
        <span class="uni-name" title="${escapeHtml(uni)}">${escapeHtml(uni)}</span>
        <button class="delete-btn" data-index="${index}" title="删除">&times;</button>
      `;
      uniList.appendChild(li);
    });
  }
  matchCount.textContent = `${currentConfig.targetUniversities.length} 所院校`;
}

function renderStyles() {
  highlightColor.value = currentConfig.highlightColor;
  borderColor.value = currentConfig.borderColor;
  badgeText.value = currentConfig.badgeText;
}

function renderGradFilter() {
  gradToggle.checked = currentConfig.requireGraduation;
  gradInput.value = (currentConfig.graduationKeywords || []).join(', ');
}

function renderAllDegree() {
  allDegreeToggle.checked = currentConfig.requireAllDegrees !== false;
}

// ==================== 事件处理 ====================

// 启用/禁用
enableToggle.addEventListener('change', async () => {
  currentConfig.enabled = enableToggle.checked;
  renderStatus();
  await saveConfig();
});

// 添加院校
async function addUniversity(name) {
  const trimmed = name.trim();
  if (!trimmed) return;
  if (currentConfig.targetUniversities.includes(trimmed)) {
    showToast('该院校已存在');
    return;
  }
  currentConfig.targetUniversities.push(trimmed);
  await saveConfig();
  renderUniList();
  newUniInput.value = '';
  newUniInput.focus();
}

addBtn.addEventListener('click', () => {
  addUniversity(newUniInput.value);
});

newUniInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    addUniversity(newUniInput.value);
  }
});

// 删除院校
uniList.addEventListener('click', async (e) => {
  if (e.target.classList.contains('delete-btn')) {
    const index = parseInt(e.target.dataset.index);
    currentConfig.targetUniversities.splice(index, 1);
    await saveConfig();
    renderUniList();
  }
});

// 导入配置
importBtn.addEventListener('click', () => {
  fileInput.click();
});

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();
    const imported = JSON.parse(text);

    if (!imported.targetUniversities || !Array.isArray(imported.targetUniversities)) {
      throw new Error('无效的配置文件格式：缺少 targetUniversities 数组');
    }

    currentConfig = { ...DEFAULT_CONFIG, ...imported };
    delete currentConfig.requireBothDegrees; // 旧版本留下的配置项，已被 requireAllDegrees 取代
    await saveConfig();
    renderAll();
    showToast(`成功导入 ${currentConfig.targetUniversities.length} 所院校`);
  } catch (err) {
    showToast(`导入失败：${err.message}`);
  }

  fileInput.value = '';
});

// 导出配置
exportBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(currentConfig, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'boss-marker-config.json';
  a.click();
  URL.revokeObjectURL(url);
  showToast('配置已导出');
});

// 应用样式
applyStyleBtn.addEventListener('click', async () => {
  currentConfig.highlightColor = highlightColor.value;
  currentConfig.borderColor = borderColor.value;
  currentConfig.badgeText = badgeText.value.trim() || '目标院校';
  renderStyles();
  await saveConfig();
  showToast('样式已应用，刷新BOSS直聘页面生效');
});

// 恢复默认
resetBtn.addEventListener('click', async () => {
  if (!confirm('确定要恢复默认配置吗？当前配置将被覆盖。')) return;
  currentConfig = { ...DEFAULT_CONFIG };
  await saveConfig();
  renderAll();
  showToast('已恢复默认配置');
});

// 应届生筛选开关
gradToggle.addEventListener('change', async () => {
  currentConfig.requireGraduation = gradToggle.checked;
  await saveConfig();
  showToast(gradToggle.checked ? '已启用应届生筛选' : '已关闭应届生筛选');
});

// 所有学历都命中开关
allDegreeToggle.addEventListener('change', async () => {
  currentConfig.requireAllDegrees = allDegreeToggle.checked;
  await saveConfig();
  showToast(allDegreeToggle.checked ? '所有学历都来自目标院校才标注' : '任一学历来自目标院校即标注');
});

// 应用应届生关键词
gradApplyBtn.addEventListener('click', async () => {
  const raw = gradInput.value;
  const keywords = raw.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  currentConfig.graduationKeywords = keywords;
  await saveConfig();
  renderGradFilter();
  showToast(`应届生关键词已更新：${keywords.join(', ') || '无'}`);
});

// ==================== 诊断 ====================
diagnoseBtn.addEventListener('click', async () => {
  diagnoseResult.innerHTML = '<span class="diagnose-hint">诊断中...</span>';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.includes('zhipin.com')) {
      diagnoseResult.innerHTML = '<span class="diagnose-warn">请在BOSS直聘「推荐牛人」页面使用诊断</span>';
      return;
    }
    const info = await chrome.tabs.sendMessage(tab.id, { action: 'diagnose' });
    renderDiagnose(info);
  } catch (e) {
    diagnoseResult.innerHTML =
      '<span class="diagnose-error">内容脚本未加载。请先刷新BOSS直聘页面(F5)，再点击诊断。</span>';
  }
});

function renderDiagnose(info) {
  let html = '';

  html += `<div class="diagnose-item"><strong>自身frame:</strong> ${info.isTop ? '顶层' : '子frame'} | 元素:${info.selfElements} | 文本长度:${info.selfTextLen}</div>`;
  html += `<div class="diagnose-item" style="font-size:11px">院校: ${info.configUnis}所 | 应届生筛选: ${info.requireGrad ? '开(' + (info.gradKeywords||[]).join(',') + ')' : '关'}${info.gradFiltered ? ' | 过滤掉: ' + info.gradFiltered + '个' : ''}</div>`;
  if (info.allDegreesMode !== undefined) {
    html += `<div class="diagnose-item" style="font-size:11px">学历条件: ${info.allDegreesMode ? '所有学历都须来自目标院校' : '任一学历来自目标院校'}${info.degreeFiltered ? ' | 学历不符未标注: ' + info.degreeFiltered + '人' : ''}</div>`;
  }
  if (info.debugCandidates && info.debugCandidates.length) {
    html += `<div class="diagnose-item" style="font-size:10px;margin-top:2px"><strong>学历判定 (${info.debugCandidates.length}):</strong></div>`;
    info.debugCandidates.forEach((c, i) => {
      const cls = c.ok ? 'diagnose-success' : 'diagnose-warn';
      html += `<div class="diagnose-item ${cls}" style="font-size:10px">[${i+1}] ${c.ok ? '标注' : '不标注'}`;
      if (c.reason) html += ` - ${escapeHtml(c.reason)}`;
      html += `</div>`;
      c.entries.forEach(e => {
        html += `<div class="diagnose-item" style="font-size:10px;color:#999">&nbsp;&nbsp;&nbsp;&nbsp;${escapeHtml(e)}</div>`;
      });
    });
  }
  if (info.gradKeywordsFound !== undefined) {
    if (info.gradKeywordsFound.length) {
      html += `<div class="diagnose-item diagnose-success" style="font-size:11px">页面文本中找到: ${info.gradKeywordsFound.join(', ')}</div>`;
    } else {
      html += `<div class="diagnose-item diagnose-warn" style="font-size:11px">页面文本中未找到应届生关键词: ${(info.gradKeywords||[]).join(', ')}</div>`;
    }
  }

  // iframe 详情
  if (info.iframes && info.iframes.length) {
    html += `<div class="diagnose-item" style="margin-top:4px"><strong>iframe (${info.iframes.length}个):</strong></div>`;
    info.iframes.forEach((f, i) => {
      const status = f.accessible
        ? '<span class="diagnose-success">可访问</span>'
        : '<span class="diagnose-warn">跨域</span>';
      html += `<div class="diagnose-item" style="font-size:11px">[${i+1}] ${status} | 元素:${f.elements} | 文本:${f.textLen} | 命中:${f.uniHits}</div>`;
      html += `<div class="diagnose-item" style="font-size:10px;color:#999">src: ${escapeHtml(f.src?.substring(0, 80) || '')}</div>`;
      if (f.textPreview) {
        html += `<div class="diagnose-item" style="font-size:10px;color:#999">预览: ${escapeHtml(f.textPreview.substring(0, 80))}</div>`;
      }
    });
  } else {
    html += '<div class="diagnose-item" style="font-size:11px">页面无 iframe</div>';
  }

  // 结果
  if (info.totalHits > 0) {
    html += `<div class="diagnose-item diagnose-success" style="margin-top:4px">总计命中: ${info.totalHits} 个 (自身:${info.selfUniHits})</div>`;
  }

  // 跳过统计
  let skipReasons = [];
  if (info.gradLeafSkip) skipReasons.push(`叶子含应届生: ${info.gradLeafSkip}`);
  if (info.noCardFound) skipReasons.push(`未找到卡片: ${info.noCardFound}`);
  if (info.gradFiltered) skipReasons.push(`应届生过滤: ${info.gradFiltered}`);
  if (info.dupSkipped) skipReasons.push(`去重跳过: ${info.dupSkipped}`);
  if (info.degreeFiltered) skipReasons.push(`学历不符: ${info.degreeFiltered}`);
  if (skipReasons.length) {
    html += `<div class="diagnose-item" style="font-size:11px;margin-top:2px">跳过: ${skipReasons.join(' | ')}</div>`;
  }

  // 跳过样本
  if (info.debugSkipped && info.debugSkipped.length) {
    html += '<div class="diagnose-item" style="font-size:10px;margin-top:2px"><strong>跳过样本:</strong></div>';
    info.debugSkipped.forEach((d, i) => {
      let detail = `[${i+1}] ${d.reason}: "${escapeHtml(d.hitText || '')}"`;
      if (d.cardW) detail += ` | 卡片:${d.cardW}x${d.cardH}`;
      if (d.cardTextPreview) detail += ` | 卡片文本:${escapeHtml(d.cardTextPreview.substring(0, 60))}`;
      html += `<div class="diagnose-item" style="font-size:10px;color:#999">${detail}</div>`;
    });
  }

  // 被标注卡片元素详情
  if (info.debugHighlighted && info.debugHighlighted.length) {
    html += `<div class="diagnose-item" style="font-size:10px;margin-top:4px"><strong>标注卡片 (${info.debugHighlighted.length}):</strong></div>`;
    info.debugHighlighted.forEach(d => {
      html += `<div class="diagnose-item" style="font-size:10px;color:#333;margin-top:2px">`;
      html += `[${d.idx}] 命中: "${escapeHtml(d.hitText)}"<br>`;
      html += `&nbsp;&nbsp;&nbsp;&nbsp;卡片: &lt;${d.cardTag} class="${escapeHtml(d.cardCls)}"&gt; ${d.cardW}x${d.cardH} pos(${d.cardX},${d.cardY})<br>`;
      html += `&nbsp;&nbsp;&nbsp;&nbsp;父: &lt;${d.parentTag}&gt; (${d.parentChildren}子) 文本: "${escapeHtml(d.cardText)}"`;
      html += `</div>`;
    });
  }

  diagnoseResult.innerHTML = html;
}

// ==================== 工具函数 ====================
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function showToast(message) {
  const existing = document.querySelector('.boss-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'boss-toast';
  toast.textContent = message;
  toast.style.cssText = `
    position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
    background: #333; color: #fff; padding: 8px 16px; border-radius: 6px;
    font-size: 13px; z-index: 9999; pointer-events: none;
  `;
  document.body.appendChild(toast);

  setTimeout(() => toast.remove(), 2000);
}

// ==================== 启动 ====================
document.addEventListener('DOMContentLoaded', () => {
  init().catch(() => {});
});
